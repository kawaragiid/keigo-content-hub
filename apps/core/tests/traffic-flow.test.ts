import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedContent, PublisherPlugin } from '@keigo/contracts';
import { WaDebounceBuffer } from '../src/core/debounce.js';
import { DispatcherService } from '../src/core/dispatcher.js';
import { TrafficController, evaluateKeywordFilter } from '../src/core/traffic-controller.js';
import { openDatabase } from '../src/db/database.js';
import { HubRepository } from '../src/db/repositories.js';
import { createLogger } from '../src/logger.js';
import { LocalVaultStorage } from '../src/plugins/storage/local-vault.js';
import { MediaVaultService } from '../src/vault/media-vault.js';

const KEY = 'b'.repeat(64);
const tmpDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keigo-traffic-'));
  tmpDirs.push(dir);
  const db = openDatabase(':memory:');
  const repo = new HubRepository(db, KEY);
  const logger = createLogger('error');
  const storage = new LocalVaultStorage(path.join(dir, 'vault'));
  const vault = new MediaVaultService({
    storage,
    repo,
    logger,
    retentionDays: 21,
    maxVaultGb: 5,
    discordMaxUploadMb: 10,
  });
  const dispatcher = new DispatcherService(repo, logger, { throttleMs: 0, retryDelaysMs: [] });
  const publishedCalls: string[] = [];
  const fakePub: PublisherPlugin = {
    type: 'discord_webhook',
    async publish(ctx) {
      publishedCalls.push(`${ctx.destination.name}:${ctx.item.archiveCode}`);
      return { externalMessageId: `msg_${ctx.item.archiveCode}`, deliveredAt: new Date().toISOString() };
    },
    async edit() {},
    async delete() {},
    async healthCheck(d) {
      return { ok: true, name: d.name, checkedAt: new Date().toISOString() };
    },
  };
  dispatcher.registerPublisher(fakePub);

  const traffic = new TrafficController(repo, vault, dispatcher, logger, {
    catchupAutoLimit: 3,
    catchupMaxItems: 5,
  });

  return { db, repo, vault, dispatcher, traffic, publishedCalls };
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('traffic flow, seed mode, catch-up, story batching, debounce, locks, burner pool', () => {
  it('respects Seed Mode cursor_only and archive_last_n without publishing', async () => {
    const { db, repo, traffic, publishedCalls } = createTestEnv();
    const t1 = repo.createTarget({
      platform: 'instagram',
      identifier: 'akun_cursor',
      mode: 'auto',
      seedMode: 'cursor_only',
      contentTypes: ['ig_feed'],
    });

    const items: NormalizedContent[] = [1, 2].map((n) => ({
      platform: 'instagram',
      contentType: 'ig_feed',
      nativeId: `pk_${n}`,
      authorName: 'akun_cursor',
      caption: `Post ${n}`,
      publishedAt: new Date(Date.now() + n * 1000).toISOString(),
      media: [],
    }));

    const res1 = await traffic.handlePollBatch(t1, items);
    expect(res1.seeded).toBe(true);
    expect(res1.archivedCount).toBe(0);
    expect(publishedCalls).toHaveLength(0);
    expect(repo.getTargetById(t1.id)?.lastSeenCursor).toBe('pk_2');
    expect(repo.searchArchivedItems({})).toHaveLength(0);

    const t2 = repo.createTarget({
      platform: 'tiktok',
      identifier: 'tt_archive',
      mode: 'auto',
      seedMode: 'archive_last_n',
      seedCount: 2,
      contentTypes: ['tiktok_video'],
    });

    const ttItems: NormalizedContent[] = [1, 2, 3].map((n) => ({
      platform: 'tiktok',
      contentType: 'tiktok_video',
      nativeId: `tt_${n}`,
      authorName: 'tt_archive',
      caption: `TT ${n}`,
      publishedAt: new Date(Date.now() + n * 1000).toISOString(),
      media: [],
    }));

    const res2 = await traffic.handlePollBatch(t2, ttItems);
    expect(res2.seeded).toBe(true);
    expect(res2.archivedCount).toBe(2);
    expect(publishedCalls).toHaveLength(0);
    const archived = repo.searchArchivedItems({ status: 'archived' });
    expect(archived).toHaveLength(2);
    db.close();
  });

  it('triggers Catch-Up Guard when items exceed limit and forces moderation', async () => {
    const { db, repo, traffic, publishedCalls } = createTestEnv();
    const target = repo.createTarget({
      platform: 'tiktok',
      identifier: 'busy_creator',
      mode: 'auto',
      contentTypes: ['tiktok_video'],
    });
    repo.updateTarget(target.id, { isSeeded: true, lastSeenCursor: 'old' });

    const dest = repo.createDestination({
      type: 'discord_webhook',
      name: 'chan_pub',
      config: { channelId: '1', channelName: 'pub', webhookId: '1', webhookToken: 't', webhookUrl: 'https://x' },
    });
    repo.createRoutingRule({ targetId: target.id, destinationId: dest.id, modeOverride: 'auto' });

    const alerts: number[] = [];
    const queued: string[] = [];
    traffic.onCatchupAlert(async (_t, total, capped) => {
      alerts.push(total, capped);
    });
    traffic.onQueueReview(async (item) => {
      queued.push(item.archiveCode);
      return `q_${item.archiveCode}`;
    });

    const batch: NormalizedContent[] = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      platform: 'tiktok',
      contentType: 'tiktok_video',
      nativeId: `vid_${n}`,
      authorName: 'busy_creator',
      caption: `Video ${n}`,
      publishedAt: new Date(Date.now() + n * 1000).toISOString(),
      media: [],
    }));

    const res = await traffic.handlePollBatch(repo.getTargetById(target.id)!, batch);
    expect(res.catchupTriggered).toBe(true);
    expect(alerts).toEqual([7, 5]);
    expect(queued).toHaveLength(5);
    expect(publishedCalls).toHaveLength(0);
    db.close();
  });

  it('batches IG Stories when batchStories=true and splits when batchStories=false', async () => {
    const { db, repo, traffic } = createTestEnv();
    const tBatch = repo.createTarget({
      platform: 'instagram',
      identifier: 'story_batched',
      batchStories: true,
      contentTypes: ['ig_story'],
    });
    repo.updateTarget(tBatch.id, { isSeeded: true });

    const stories: NormalizedContent[] = [1, 2, 3].map((n) => ({
      platform: 'instagram',
      contentType: 'ig_story',
      nativeId: `st_${n}`,
      authorName: 'story_batched',
      caption: `Story ${n}`,
      publishedAt: new Date(Date.now() + n * 1000).toISOString(),
      media: [{ type: 'image', filename: `s${n}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(`img${n}`) }],
    }));

    const resBatched = await traffic.handlePollBatch(repo.getTargetById(tBatch.id)!, stories);
    expect(resBatched.processed).toHaveLength(1);
    expect(resBatched.processed[0].item.contentType).toBe('ig_story_batch');
    expect(resBatched.processed[0].assets).toHaveLength(3);

    const tSplit = repo.createTarget({
      platform: 'instagram',
      identifier: 'story_split',
      batchStories: false,
      contentTypes: ['ig_story'],
    });
    repo.updateTarget(tSplit.id, { isSeeded: true });

    const stories2: NormalizedContent[] = [1, 2].map((n) => ({
      platform: 'instagram',
      contentType: 'ig_story',
      nativeId: `st2_${n}`,
      authorName: 'story_split',
      caption: `StorySplit ${n}`,
      publishedAt: new Date(Date.now() + n * 1000).toISOString(),
      media: [],
    }));
    const resSplit = await traffic.handlePollBatch(repo.getTargetById(tSplit.id)!, stories2);
    expect(resSplit.processed).toHaveLength(2);
    expect(resSplit.processed.every((p) => p.item.contentType === 'ig_story')).toBe(true);
    db.close();
  });

  it('merges burst WA messages in WaDebounceBuffer', async () => {
    vi.useFakeTimers();
    const flushed: NormalizedContent[] = [];
    const buf = new WaDebounceBuffer({
      debounceMs: 500,
      maxWaitMs: 1500,
      onFlush: async (m) => {
        flushed.push(m);
      },
    });

    buf.push({
      platform: 'wa',
      contentType: 'wa_message',
      targetId: 10,
      nativeId: 'm1',
      authorName: 'Info Kampus',
      caption: 'Pengumuman penting:',
      publishedAt: '2026-12-06T10:00:00Z',
      media: [],
    });
    buf.push({
      platform: 'wa',
      contentType: 'wa_message',
      targetId: 10,
      nativeId: 'm2',
      authorName: 'Info Kampus',
      caption: 'Lampiran jadwal',
      publishedAt: '2026-12-06T10:00:05Z',
      media: [{ type: 'image', filename: 'jadwal.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('abc') }],
    });

    await vi.advanceTimersByTimeAsync(600);
    expect(flushed).toHaveLength(1);
    expect(flushed[0].nativeId).toBe('m1+m2');
    expect(flushed[0].caption).toContain('Pengumuman penting:');
    expect(flushed[0].caption).toContain('Lampiran jadwal');
    expect(flushed[0].media).toHaveLength(1);
    vi.useRealTimers();
  });

  it('filters keywords (substring + regex) and deduplicates identical content', async () => {
    expect(evaluateKeywordFilter('Promo resmi minggu ini', ['resmi'], ['endorse'])).toBe(true);
    expect(evaluateKeywordFilter('Ini paid promote endorse ya', ['promo'], ['/endorse|paid promote/i'])).toBe(false);
    expect(evaluateKeywordFilter('Update santai saja', ['penting'], [])).toBe(false);

    const { db, repo, traffic, publishedCalls } = createTestEnv();
    const target = repo.createTarget({
      platform: 'wa',
      identifier: '123@newsletter',
      mode: 'auto',
      contentTypes: ['wa_message'],
    });
    repo.updateTarget(target.id, { isSeeded: true });
    const dest = repo.createDestination({
      type: 'discord_webhook',
      name: 'wa_out',
      config: { channelId: '2', channelName: 'wa', webhookId: '2', webhookToken: 't', webhookUrl: 'https://y' },
    });
    repo.createRoutingRule({
      targetId: target.id,
      destinationId: dest.id,
      includeKeywords: ['penting'],
      excludeKeywords: ['hoax'],
    });

    const filteredRes = await traffic.ingestItem({
      platform: 'wa',
      contentType: 'wa_message',
      targetId: target.id,
      nativeId: 'wa_1',
      authorName: 'WA',
      caption: 'Ini berita hoax atau biasa',
      publishedAt: new Date().toISOString(),
      media: [],
    });
    expect(filteredRes.item.status).toBe('filtered');
    expect(publishedCalls).toHaveLength(0);

    const okItem: NormalizedContent = {
      platform: 'wa',
      contentType: 'wa_message',
      targetId: target.id,
      nativeId: 'wa_2',
      authorName: 'WA',
      caption: 'Info penting hari ini',
      publishedAt: new Date().toISOString(),
      media: [],
    };
    const first = await traffic.ingestItem(okItem);
    const dup = await traffic.ingestItem(okItem);
    expect(first.duplicate).toBe(false);
    expect(first.routedAutoCount).toBe(1);
    expect(dup.duplicate).toBe(true);
    expect(publishedCalls).toHaveLength(1);
    db.close();
  });

  it('enforces atomic moderator lock and LRU burner rotation with cooldown recovery', () => {
    const db = openDatabase(':memory:');
    const repo = new HubRepository(db, KEY);

    const item = repo.createScrapedItem({
      platform: 'instagram',
      contentType: 'ig_feed',
      nativeId: 'x1',
      contentHash: 'h1',
      authorName: 'a',
      caption: 'c',
      publishedAt: new Date().toISOString(),
      status: 'pending_review',
    });

    expect(repo.acquireItemLock(item.id, 'mod_A')).toEqual({ acquired: true, lockedBy: 'mod_A' });
    expect(repo.acquireItemLock(item.id, 'mod_B')).toEqual({ acquired: false, lockedBy: 'mod_A' });
    expect(repo.releaseItemLock(item.id, 'mod_A')).toBe(true);
    expect(repo.acquireItemLock(item.id, 'mod_B')).toEqual({ acquired: true, lockedBy: 'mod_B' });

    const b1 = repo.upsertBurnerAccount({ platform: 'instagram', label: 'ig1', sessionPlaintext: '{"a":1}' });
    const b2 = repo.upsertBurnerAccount({ platform: 'instagram', label: 'ig2', sessionPlaintext: '{"a":2}' });

    const firstPick = repo.selectNextActiveBurner('instagram');
    expect(firstPick?.id).toBe(b1.id);
    const secondPick = repo.selectNextActiveBurner('instagram');
    expect(secondPick?.id).toBe(b2.id);

    // Put ig1 in expired cooldown and verify auto-recovery
    repo.updateBurnerStatus(b1.id, 'cooldown', {
      cooldownUntil: new Date(Date.now() - 10_000).toISOString(),
    });
    repo.updateBurnerStatus(b2.id, 'challenge', { lastError: 'checkpoint' });

    const recovered = repo.selectNextActiveBurner('instagram');
    expect(recovered?.id).toBe(b1.id);
    expect(recovered?.status).toBe('active');
    db.close();
  });
});
