import type {
  MediaAssetRecord,
  NormalizedContent,
  RoutingRuleRecord,
  ScrapedItemRecord,
  TargetRecord,
} from '@keigo/contracts';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import { sha256Hex } from '../security/crypto.js';
import { isSafeRegexPattern } from '../security/url-guard.js';
import type { MediaVaultService } from '../vault/media-vault.js';
import type { DispatcherService } from './dispatcher.js';

export function matchesKeywordPattern(text: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
    const lastSlash = trimmed.lastIndexOf('/');
    const body = trimmed.slice(1, lastSlash);
    const flags = trimmed.slice(lastSlash + 1) || 'i';
    if (!isSafeRegexPattern(body)) {
      return text.toLowerCase().includes(trimmed.toLowerCase());
    }
    try {
      const rx = new RegExp(body, flags);
      return rx.test(text);
    } catch {
      return text.toLowerCase().includes(trimmed.toLowerCase());
    }
  }
  return text.toLowerCase().includes(trimmed.toLowerCase());
}

export function evaluateKeywordFilter(
  caption: string,
  includeKeywords: string[],
  excludeKeywords: string[],
): boolean {
  for (const ex of excludeKeywords) {
    if (matchesKeywordPattern(caption, ex)) return false;
  }
  if (includeKeywords.length > 0) {
    return includeKeywords.some((inc) => matchesKeywordPattern(caption, inc));
  }
  return true;
}

export function computeContentHash(content: NormalizedContent): string {
  return sha256Hex(
    JSON.stringify({
      platform: content.platform,
      nativeId: content.nativeId,
      caption: content.caption.trim(),
      mediaCount: content.media.length,
      sourceUrl: content.sourceUrl ?? '',
    }),
  );
}

export interface IngestResult {
  duplicate: boolean;
  item: ScrapedItemRecord;
  assets: MediaAssetRecord[];
  routedAutoCount: number;
  queuedForReview: boolean;
}

export interface PollBatchResult {
  seeded: boolean;
  archivedCount: number;
  catchupTriggered: boolean;
  processed: IngestResult[];
}

export class TrafficController {
  private queueNotifier?: (
    item: ScrapedItemRecord,
    assets: MediaAssetRecord[],
    suggestedRules: RoutingRuleRecord[],
  ) => Promise<string | null>;

  private catchupNotifier?: (
    target: TargetRecord,
    totalFound: number,
    cappedCount: number,
  ) => Promise<void>;

  constructor(
    private readonly repo: HubRepository,
    private readonly vault: MediaVaultService,
    private readonly dispatcher: DispatcherService,
    private readonly logger: AppLogger,
    private readonly options: {
      catchupAutoLimit: number;
      catchupMaxItems: number;
    },
  ) {}

  onQueueReview(
    handler: (
      item: ScrapedItemRecord,
      assets: MediaAssetRecord[],
      suggestedRules: RoutingRuleRecord[],
    ) => Promise<string | null>,
  ): void {
    this.queueNotifier = handler;
  }

  onCatchupAlert(
    handler: (target: TargetRecord, totalFound: number, cappedCount: number) => Promise<void>,
  ): void {
    this.catchupNotifier = handler;
  }

  async handlePollBatch(target: TargetRecord, rawItems: NormalizedContent[]): Promise<PollBatchResult> {
    if (rawItems.length === 0) {
      return { seeded: false, archivedCount: 0, catchupTriggered: false, processed: [] };
    }

    // Sort chronologically oldest -> newest
    const sorted = [...rawItems].sort(
      (a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt),
    );
    const feedItems = sorted.filter((i) => i.contentType !== 'ig_story' && i.contentType !== 'ig_story_batch');
    const storyItems = sorted.filter((i) => i.contentType === 'ig_story' || i.contentType === 'ig_story_batch');

    const newestFeedCursor =
      feedItems.length > 0 ? feedItems[feedItems.length - 1].nativeId : target.lastSeenCursor;
    const newestStoryCursor =
      storyItems.length > 0 ? storyItems[storyItems.length - 1].nativeId : target.lastStoryCursor;

    // 1. Seed Mode Anti-Flood on initial poll
    if (!target.isSeeded) {
      let archivedCount = 0;
      if (target.seedMode === 'archive_last_n') {
        const toArchive = sorted.slice(-Math.max(1, target.seedCount));
        for (const item of toArchive) {
          const res = await this.ingestItem(
            { ...item, targetId: target.id },
            { forceStatus: 'archived' },
          );
          if (!res.duplicate) archivedCount++;
        }
      }
      this.repo.updateTarget(target.id, {
        isSeeded: true,
        lastSeenCursor: newestFeedCursor,
        lastStoryCursor: newestStoryCursor,
        lastCheckedAt: new Date().toISOString(),
        emptyPollStreak: 0,
      });
      return { seeded: true, archivedCount, catchupTriggered: false, processed: [] };
    }

    // Deduplicate BEFORE IG Story Batching & Catch-Up Guard so repeated items never trigger false catch-up alerts
    const unseenItems: NormalizedContent[] = [];
    for (const raw of sorted) {
      const candidate = { ...raw, targetId: target.id };
      const hash = computeContentHash(candidate);
      const dup = this.repo.findDuplicateItem(candidate.platform, target.id, candidate.nativeId, hash);
      if (!dup) unseenItems.push(candidate);
    }

    if (unseenItems.length === 0) {
      this.repo.updateTarget(target.id, {
        lastSeenCursor: newestFeedCursor,
        lastStoryCursor: newestStoryCursor,
        lastCheckedAt: new Date().toISOString(),
      });
      return { seeded: false, archivedCount: 0, catchupTriggered: false, processed: [] };
    }

    // 2. IG Story Batching
    let candidates: NormalizedContent[] = unseenItems;
    if (target.platform === 'instagram' && target.batchStories) {
      const stories = candidates.filter((i) => i.contentType === 'ig_story');
      const others = candidates.filter((i) => i.contentType !== 'ig_story');
      if (stories.length > 1) {
        const first = stories[0];
        const last = stories[stories.length - 1];
        const batchId = `story_batch_${first.nativeId}_${last.nativeId}`;
        const bundled: NormalizedContent = {
          platform: 'instagram',
          contentType: 'ig_story_batch',
          targetId: target.id,
          nativeId: batchId,
          batchGroupId: batchId,
          authorName: first.authorName,
          authorAvatarUrl: first.authorAvatarUrl,
          caption: `Story Update (${stories.length} Story baru dari ${first.authorName})`,
          sourceUrl: last.sourceUrl ?? first.sourceUrl,
          publishedAt: last.publishedAt,
          media: stories.flatMap((s) => s.media),
          rawMetadata: { storyIds: stories.map((s) => s.nativeId) },
        };
        candidates = [...others, bundled].sort(
          (a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt),
        );
      }
    }

    // 3. Catch-Up Anti-Flood Guard
    const autoLimit = this.repo.getNumberConfig('catchup_auto_limit', this.options.catchupAutoLimit);
    const maxItems = this.repo.getNumberConfig('catchup_max_items', this.options.catchupMaxItems);
    const totalFound = candidates.length;
    let catchupTriggered = false;

    if (totalFound > autoLimit) {
      catchupTriggered = true;
      candidates = candidates.slice(-maxItems);
      if (this.catchupNotifier) {
        await this.catchupNotifier(target, totalFound, candidates.length);
      }
    }

    const processed: IngestResult[] = [];
    for (const item of candidates) {
      const res = await this.ingestItem(item, {
        forceModeration: catchupTriggered,
        isCatchup: catchupTriggered,
      });
      processed.push(res);
    }

    this.repo.updateTarget(target.id, {
      lastSeenCursor: newestFeedCursor,
      lastStoryCursor: newestStoryCursor,
      lastCheckedAt: new Date().toISOString(),
      emptyPollStreak: 0,
    });

    return { seeded: false, archivedCount: 0, catchupTriggered, processed };
  }

  async ingestItem(
    content: NormalizedContent,
    options: {
      forceModeration?: boolean;
      forceStatus?: 'archived' | 'pending_review';
      isCatchup?: boolean;
      explicitDestinationIds?: number[];
    } = {},
  ): Promise<IngestResult> {
    const contentHash = computeContentHash(content);

    const existing = this.repo.findDuplicateItem(
      content.platform,
      content.targetId ?? null,
      content.nativeId,
      contentHash,
    );
    if (existing) {
      return {
        duplicate: true,
        item: existing,
        assets: this.repo.listMediaAssetsByItem(existing.id),
        routedAutoCount: 0,
        queuedForReview: false,
      };
    }

    const item = this.repo.createScrapedItem({
      targetId: content.targetId ?? null,
      platform: content.platform,
      contentType: content.contentType,
      nativeId: content.nativeId,
      contentHash,
      batchGroupId: content.batchGroupId ?? null,
      authorName: content.authorName,
      authorAvatarUrl: content.authorAvatarUrl ?? null,
      caption: content.caption,
      sourceUrl: content.sourceUrl ?? null,
      publishedAt: content.publishedAt,
      status: 'ingested',
      isCatchup: options.isCatchup ?? false,
      rawMetadata: content.rawMetadata,
    });

    const assets =
      content.media.length > 0 ? await this.vault.ingestMediaForItem(item, content.media) : [];

    if (options.forceStatus === 'archived') {
      this.repo.updateItemStatus(item.id, 'archived');
      return {
        duplicate: false,
        item: this.repo.getItemById(item.id)!,
        assets,
        routedAutoCount: 0,
        queuedForReview: false,
      };
    }

    // Explicit direct destinations (e.g., digest or API direct publish)
    if (options.explicitDestinationIds && options.explicitDestinationIds.length > 0 && !options.forceModeration) {
      const uniqueDestIds = [...new Set(options.explicitDestinationIds)];
      const res = await this.dispatcher.dispatchToMany(
        item.id,
        uniqueDestIds.map((destinationId) => ({
          destinationId,
          deliveryType: content.platform === 'digest' ? 'digest' : 'auto',
          event: content.platform === 'digest' ? 'digest.published' : 'content.published',
        })),
      );
      return {
        duplicate: false,
        item: this.repo.getItemById(item.id)!,
        assets,
        routedAutoCount: res.succeeded,
        queuedForReview: false,
      };
    }

    const target = content.targetId ? this.repo.getTargetById(content.targetId) : null;
    const enabledDestIds = new Set(this.repo.listDestinations(true).map((d) => d.id));
    const allRules = content.targetId
      ? this.repo
          .listRoutingRules(content.targetId)
          .filter(
            (r) =>
              r.isEnabled &&
              enabledDestIds.has(r.destinationId) &&
              (r.contentTypeFilter === '*' || r.contentTypeFilter === content.contentType),
          )
      : [];

    if (allRules.length > 0) {
      const passedRules = allRules.filter((r) =>
        evaluateKeywordFilter(content.caption, r.includeKeywords, r.excludeKeywords),
      );

      if (passedRules.length === 0) {
        const blockedByExclude = allRules.some(
          (r) => r.excludeKeywords.length > 0 && !evaluateKeywordFilter(content.caption, [], r.excludeKeywords),
        );
        if (content.platform === 'wa' && !blockedByExclude) {
          this.repo.updateItemStatus(item.id, 'pending_review');
          if (this.queueNotifier) {
            const msgId = await this.queueNotifier(this.repo.getItemById(item.id)!, assets, []);
            if (msgId) this.repo.updateItemStatus(item.id, 'pending_review', msgId);
          }
          return {
            duplicate: false,
            item: this.repo.getItemById(item.id)!,
            assets,
            routedAutoCount: 0,
            queuedForReview: true,
          };
        }

        this.repo.updateItemStatus(item.id, 'filtered');
        this.logger.info({ archiveCode: item.archiveCode }, 'Item filtered by keyword rules (kept in archive)');
        return {
          duplicate: false,
          item: this.repo.getItemById(item.id)!,
          assets,
          routedAutoCount: 0,
          queuedForReview: false,
        };
      }

      const autoByDest = new Map<number, RoutingRuleRecord>();
      const modByDest = new Map<number, RoutingRuleRecord>();

      for (const rule of passedRules) {
        const effectiveMode = options.forceModeration
          ? 'moderation'
          : (rule.modeOverride ?? target?.mode ?? 'moderation');
        if (effectiveMode === 'auto') {
          if (!autoByDest.has(rule.destinationId)) autoByDest.set(rule.destinationId, rule);
        } else if (!modByDest.has(rule.destinationId)) {
          modByDest.set(rule.destinationId, rule);
        }
      }

      const autoRules = [...autoByDest.values()];
      const modRules = [...modByDest.values()].filter((r) => !autoByDest.has(r.destinationId));

      let routedAutoCount = 0;
      if (autoRules.length > 0) {
        const res = await this.dispatcher.dispatchToMany(
          item.id,
          autoRules.map((r) => ({
            destinationId: r.destinationId,
            deliveryType: 'auto',
            event: 'content.published',
            mentionRoleId: r.mentionRoleId,
          })),
        );
        routedAutoCount = res.succeeded;
      }

      let queuedForReview = false;
      if (modRules.length > 0) {
        const currentAfterAuto = this.repo.getItemById(item.id)!;
        const targetStatus = currentAfterAuto.status === 'published' ? 'published' : 'pending_review';
        this.repo.updateItemStatus(item.id, targetStatus);
        const updatedItem = this.repo.getItemById(item.id)!;
        const msgId = this.queueNotifier
          ? await this.queueNotifier(updatedItem, assets, modRules)
          : null;
        if (msgId) {
          this.repo.updateItemStatus(item.id, targetStatus, msgId);
        }
        queuedForReview = true;
      }

      return {
        duplicate: false,
        item: this.repo.getItemById(item.id)!,
        assets,
        routedAutoCount,
        queuedForReview,
      };
    }

    // No routing rules configured or manual /ingest -> queue for moderation
    this.repo.updateItemStatus(item.id, 'pending_review');
    const updatedItem = this.repo.getItemById(item.id)!;
    const msgId = this.queueNotifier ? await this.queueNotifier(updatedItem, assets, []) : null;
    if (msgId) {
      this.repo.updateItemStatus(item.id, 'pending_review', msgId);
    }

    return {
      duplicate: false,
      item: this.repo.getItemById(item.id)!,
      assets,
      routedAutoCount: 0,
      queuedForReview: true,
    };
  }
}
