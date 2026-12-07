import type {
  DeadLetterJobRecord,
  DeliveryType,
  DestinationRecord,
  DestinationType,
  PublisherPlugin,
  ScrapedItemRecord,
  WebhookEventType,
} from '@keigo/contracts';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';

export interface DispatchJobPayload {
  itemId: number;
  destinationId: number;
  deliveryType: DeliveryType;
  event: WebhookEventType;
  customCaption?: string | null;
  mentionRoleId?: string | null;
  actedByUserId?: string | null;
}

export class DispatcherService {
  private readonly publishers = new Map<DestinationType, PublisherPlugin>();
  private readonly destQueues = new Map<number, Promise<void>>();
  private readonly lastSentAt = new Map<number, number>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private stopped = false;
  private dlqNotifier?: (
    job: DeadLetterJobRecord,
    item: ScrapedItemRecord | null,
    dest: DestinationRecord | null,
  ) => Promise<void>;

  constructor(
    private readonly repo: HubRepository,
    private readonly logger: AppLogger,
    private readonly options: {
      throttleMs?: number;
      retryDelaysMs?: number[];
      backgroundRetries?: boolean;
    } = {},
  ) {}

  stop(): void {
    this.stopped = true;
    for (const timer of this.retryTimers) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
  }

  registerPublisher(plugin: PublisherPlugin): void {
    this.publishers.set(plugin.type, plugin);
  }

  getPublisher(type: DestinationType): PublisherPlugin | undefined {
    return this.publishers.get(type);
  }

  onDeadLetter(
    handler: (
      job: DeadLetterJobRecord,
      item: ScrapedItemRecord | null,
      dest: DestinationRecord | null,
    ) => Promise<void>,
  ): void {
    this.dlqNotifier = handler;
  }

  private enqueueForDestination<T>(destinationId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.destQueues.get(destinationId) ?? Promise.resolve();
    const throttleMs = this.options.throttleMs ?? 2500;

    const run = prev.then(async () => {
      const last = this.lastSentAt.get(destinationId) ?? 0;
      const waitMs = Math.max(0, last + throttleMs - Date.now());
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      try {
        return await fn();
      } finally {
        this.lastSentAt.set(destinationId, Date.now());
      }
    });

    this.destQueues.set(
      destinationId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private async executeSinglePublish(job: DispatchJobPayload): Promise<string | null> {
    const item = this.repo.getItemById(job.itemId);
    if (!item) throw new Error(`Item #${job.itemId} not found`);
    const destination = this.repo.getDestinationById(job.destinationId);
    if (!destination) throw new Error(`Destination #${job.destinationId} not found`);
    if (!destination.isEnabled) throw new Error(`Destination "${destination.name}" is disabled`);

    const publisher = this.publishers.get(destination.type);
    if (!publisher) throw new Error(`No publisher registered for type "${destination.type}"`);

    const assets = this.repo.listMediaAssetsByItem(item.id);
    const template = destination.templateId ? this.repo.getTemplateById(destination.templateId) : null;
    const target = item.targetId ? this.repo.getTargetById(item.targetId) : null;

    const result = await this.enqueueForDestination(destination.id, () =>
      publisher.publish({
        item,
        assets,
        destination,
        template,
        deliveryType: job.deliveryType,
        event: job.event,
        customCaption: job.customCaption,
        mentionRoleId: job.mentionRoleId,
        actedByUserId: job.actedByUserId,
        sourceDisplayName: target?.displayName ?? item.authorName,
        sourceAvatarUrl: target?.avatarUrl ?? item.authorAvatarUrl,
      }),
    );

    this.repo.createDeliveryLog({
      itemId: item.id,
      destinationId: destination.id,
      deliveryType: job.deliveryType,
      externalMessageId: result.externalMessageId,
      actedByUserId: job.actedByUserId ?? null,
      customCaption: job.customCaption ?? null,
      mentionRoleId: job.mentionRoleId ?? null,
      status: 'sent',
      deliveredAt: result.deliveredAt,
    });

    if (item.status !== 'published') {
      this.repo.updateItemStatus(item.id, 'published');
    }

    return result.externalMessageId;
  }

  private async recordDeadLetter(
    job: DispatchJobPayload,
    lastErr: unknown,
    attempts: number,
  ): Promise<DeadLetterJobRecord> {
    const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    this.repo.createDeliveryLog({
      itemId: job.itemId,
      destinationId: job.destinationId,
      deliveryType: job.deliveryType,
      actedByUserId: job.actedByUserId ?? null,
      customCaption: job.customCaption ?? null,
      mentionRoleId: job.mentionRoleId ?? null,
      status: 'failed',
      errorMessage: errMsg,
    });

    const dlqJob = this.repo.createDeadLetterJob({
      jobType: 'dispatch',
      itemId: job.itemId,
      destinationId: job.destinationId,
      payload: job as unknown as Record<string, unknown>,
      errorMessage: errMsg,
      attempts,
    });

    if (this.dlqNotifier) {
      const item = this.repo.getItemById(job.itemId);
      const dest = this.repo.getDestinationById(job.destinationId);
      await this.dlqNotifier(dlqJob, item, dest);
    }
    return dlqJob;
  }

  private scheduleRetryAttempt(
    job: DispatchJobPayload,
    retryDelays: number[],
    delayIndex: number,
  ): void {
    if (this.stopped) return;
    const delayMs = retryDelays[delayIndex];
    const maxAttempts = retryDelays.length + 1;
    const attempt = delayIndex + 2;

    const timer = setTimeout(async () => {
      this.retryTimers.delete(timer);
      if (this.stopped) return;
      try {
        await this.executeSinglePublish(job);
        this.logger.info(
          { attempt, itemId: job.itemId, destinationId: job.destinationId },
          'Background dispatch retry succeeded',
        );
      } catch (err) {
        this.logger.warn(
          { err, attempt, maxAttempts, itemId: job.itemId, destinationId: job.destinationId },
          'Background dispatch retry failed',
        );
        if (delayIndex + 1 < retryDelays.length) {
          this.scheduleRetryAttempt(job, retryDelays, delayIndex + 1);
        } else {
          await this.recordDeadLetter(job, err, maxAttempts);
        }
      }
    }, delayMs);

    this.retryTimers.add(timer);
  }

  async dispatchWithRetry(
    job: DispatchJobPayload,
  ): Promise<{ ok: boolean; retryScheduled?: boolean; dlqJob?: DeadLetterJobRecord }> {
    const retryDelays = this.options.retryDelaysMs ?? [30_000, 120_000, 600_000];
    const maxAttempts = retryDelays.length + 1;

    if (this.options.backgroundRetries) {
      try {
        await this.executeSinglePublish(job);
        return { ok: true };
      } catch (err) {
        this.logger.warn(
          { err, attempt: 1, maxAttempts, itemId: job.itemId, destinationId: job.destinationId },
          'Initial dispatch attempt failed; scheduling background retry',
        );
        if (retryDelays.length > 0) {
          this.scheduleRetryAttempt(job, retryDelays, 0);
          return { ok: false, retryScheduled: true };
        }
        const dlqJob = await this.recordDeadLetter(job, err, maxAttempts);
        return { ok: false, dlqJob };
      }
    }

    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.executeSinglePublish(job);
        return { ok: true };
      } catch (err) {
        lastErr = err;
        this.logger.warn(
          { err, attempt, maxAttempts, itemId: job.itemId, destinationId: job.destinationId },
          'Dispatch attempt failed',
        );
        if (attempt <= retryDelays.length) {
          await new Promise((r) => setTimeout(r, retryDelays[attempt - 1]));
        }
      }
    }

    const dlqJob = await this.recordDeadLetter(job, lastErr, maxAttempts);
    return { ok: false, dlqJob };
  }

  async retryDeadLetterJob(dlqId: number, actorId: string): Promise<{ ok: boolean; error?: string }> {
    const dlq = this.repo.getDeadLetterJobById(dlqId);
    if (!dlq) return { ok: false, error: 'DLQ job tidak ditemukan' };
    if (dlq.resolvedAt) return { ok: false, error: 'DLQ job sudah diselesaikan' };

    const payload = JSON.parse(dlq.payloadJson) as DispatchJobPayload;
    try {
      await this.executeSinglePublish({ ...payload, actedByUserId: actorId });
      this.repo.resolveDeadLetterJob(dlq.id);
      this.repo.addAuditLog(actorId, 'dlq.retried', { dlqId: dlq.id, itemId: dlq.itemId });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  }

  ignoreDeadLetterJob(dlqId: number, actorId: string): boolean {
    const dlq = this.repo.getDeadLetterJobById(dlqId);
    if (!dlq || dlq.resolvedAt) return false;
    this.repo.resolveDeadLetterJob(dlqId);
    this.repo.addAuditLog(actorId, 'dlq.ignored', { dlqId });
    return true;
  }

  async dispatchToMany(
    itemId: number,
    targets: Array<{
      destinationId: number;
      deliveryType: DeliveryType;
      event?: WebhookEventType;
      customCaption?: string | null;
      mentionRoleId?: string | null;
      actedByUserId?: string | null;
    }>,
  ): Promise<{ succeeded: number; failed: number }> {
    let succeeded = 0;
    let failed = 0;
    for (const t of targets) {
      const res = await this.dispatchWithRetry({
        itemId,
        destinationId: t.destinationId,
        deliveryType: t.deliveryType,
        event: t.event ?? (t.deliveryType === 'reshare' ? 'content.reshared' : 'content.published'),
        customCaption: t.customCaption,
        mentionRoleId: t.mentionRoleId,
        actedByUserId: t.actedByUserId,
      });
      if (res.ok) succeeded++;
      else failed++;
    }
    return { succeeded, failed };
  }

  async reshareItem(
    archiveCode: string,
    destinationIds: number[],
    options: {
      actorId: string;
      customCaption?: string | null;
      mentionRoleId?: string | null;
    },
  ): Promise<{ ok: boolean; succeeded: number; failed: number; error?: string }> {
    const item = this.repo.getItemByArchiveCode(archiveCode);
    if (!item) return { ok: false, succeeded: 0, failed: 0, error: `Arsip ${archiveCode} tidak ditemukan` };

    const res = await this.dispatchToMany(
      item.id,
      destinationIds.map((destinationId) => ({
        destinationId,
        deliveryType: 'reshare',
        event: 'content.reshared',
        customCaption: options.customCaption ?? null,
        mentionRoleId: options.mentionRoleId ?? null,
        actedByUserId: options.actorId,
      })),
    );
    this.repo.addAuditLog(options.actorId, 'archive.reshare', {
      archiveCode: item.archiveCode,
      destinationIds,
      succeeded: res.succeeded,
      failed: res.failed,
    });
    return { ok: true, ...res };
  }

  async editPublishedPost(
    archiveCode: string,
    newCaption: string,
    actorId: string,
  ): Promise<{ updatedCount: number; errors: string[] }> {
    const item = this.repo.getItemByArchiveCode(archiveCode);
    if (!item) throw new Error(`Arsip ${archiveCode} tidak ditemukan`);

    const deliveries = this.repo
      .listDeliveriesForItem(item.id)
      .filter((d) => (d.status === 'sent' || d.status === 'edited') && d.externalMessageId);

    const assets = this.repo.listMediaAssetsByItem(item.id);
    const target = item.targetId ? this.repo.getTargetById(item.targetId) : null;
    let updatedCount = 0;
    const errors: string[] = [];

    for (const del of deliveries) {
      const dest = this.repo.getDestinationById(del.destinationId);
      if (!dest) continue;
      const publisher = this.publishers.get(dest.type);
      if (!publisher) continue;
      const template = dest.templateId ? this.repo.getTemplateById(dest.templateId) : null;

      try {
        await publisher.edit({
          item,
          assets,
          destination: dest,
          template,
          deliveryType: del.deliveryType,
          event: 'content.updated',
          externalMessageId: del.externalMessageId!,
          newCaption,
          mentionRoleId: del.mentionRoleId,
          actedByUserId: actorId,
          sourceDisplayName: target?.displayName ?? item.authorName,
          sourceAvatarUrl: target?.avatarUrl ?? item.authorAvatarUrl,
        });
        this.repo.updateDeliveryStatus(del.id, 'edited', newCaption);
        updatedCount++;
      } catch (err) {
        errors.push(`${dest.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    this.repo.updateItemCaption(item.id, newCaption);
    this.repo.addAuditLog(actorId, 'post.edited', { archiveCode: item.archiveCode, updatedCount, errors });
    return { updatedCount, errors };
  }

  async recallPublishedPost(
    archiveCode: string,
    actorId: string,
  ): Promise<{ recalledCount: number; errors: string[] }> {
    const item = this.repo.getItemByArchiveCode(archiveCode);
    if (!item) throw new Error(`Arsip ${archiveCode} tidak ditemukan`);

    const deliveries = this.repo
      .listDeliveriesForItem(item.id)
      .filter((d) => (d.status === 'sent' || d.status === 'edited') && d.externalMessageId);

    let recalledCount = 0;
    const errors: string[] = [];

    for (const del of deliveries) {
      const dest = this.repo.getDestinationById(del.destinationId);
      if (!dest) continue;
      const publisher = this.publishers.get(dest.type);
      if (!publisher) continue;

      try {
        await publisher.delete({
          item,
          destination: dest,
          externalMessageId: del.externalMessageId!,
          actedByUserId: actorId,
        });
        this.repo.updateDeliveryStatus(del.id, 'recalled');
        recalledCount++;
      } catch (err) {
        errors.push(`${dest.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    this.repo.updateItemStatus(item.id, 'archived');
    this.repo.addAuditLog(actorId, 'post.recalled', { archiveCode: item.archiveCode, recalledCount, errors });
    return { recalledCount, errors };
  }
}
