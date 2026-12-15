import fs from 'node:fs/promises';
import path from 'node:path';
import type { TargetRecord } from '@keigo/contracts';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import {
  mapWorkerPayloadToNormalized,
  type PythonWorkerClient,
} from '../plugins/ingestors/worker-bridge.js';
import type { WaBaileysIngestor } from '../plugins/ingestors/wa-baileys.js';
import type { MediaVaultService } from '../vault/media-vault.js';
import type { DigestService } from './digest.js';
import type { DispatcherService } from './dispatcher.js';
import type { TrafficController } from './traffic-controller.js';

export type SystemAlertFn = (title: string, message: string) => Promise<void>;

export class AdaptiveScheduler {
  private mainTimer: ReturnType<typeof setInterval> | null = null;
  private waStartupTimer: ReturnType<typeof setTimeout> | null = null;
  private waSyncTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private tickRunning = false;
  private lastScrapeDispatchedAt = 0;
  private alertFn?: SystemAlertFn;
  private dashboardRefreshFn?: () => Promise<void>;

  constructor(
    private readonly deps: {
      repo: HubRepository;
      worker: PythonWorkerClient;
      traffic: TrafficController;
      dispatcher: DispatcherService;
      digest: DigestService;
      vault: MediaVaultService;
      waIngestor?: WaBaileysIngestor;
      backupDir: string;
      logger: AppLogger;
    },
  ) {}

  onSystemAlert(handler: SystemAlertFn): void {
    this.alertFn = handler;
  }

  onDashboardRefresh(handler: () => Promise<void>): void {
    this.dashboardRefreshFn = handler;
  }

  start(): void {
    // Tick every 30s for scheduled posts, digests, and staggered single-target poll
    this.mainTimer = setInterval(() => {
      void this.tick();
    }, 30_000);

    // WA newsletter fallback sync: initial sync 20s after boot + every 3 minutes
    if (this.deps.waIngestor) {
      const runWaSync = () => {
        void this.deps.waIngestor?.syncSubscribedChannels(async (targetId, items) => {
          const target = this.deps.repo.getTargetById(targetId);
          if (target) await this.deps.traffic.handlePollBatch(target, items);
        });
      };
      this.waStartupTimer = setTimeout(runWaSync, 20_000);
      this.waSyncTimer = setInterval(runWaSync, 3 * 60_000);
    }

    // Daily vault pruning & SQLite backup every 6 hours (lightweight check)
    this.maintenanceTimer = setInterval(() => {
      void this.runMaintenance();
    }, 6 * 3600_000);
  }

  stop(): void {
    if (this.mainTimer) clearInterval(this.mainTimer);
    if (this.waStartupTimer) clearTimeout(this.waStartupTimer);
    if (this.waSyncTimer) clearInterval(this.waSyncTimer);
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.mainTimer = null;
    this.waStartupTimer = null;
    this.waSyncTimer = null;
    this.maintenanceTimer = null;
  }

  async tick(): Promise<void> {
    if (this.tickRunning) return;
    this.tickRunning = true;

    try {
      await this.publishDueScheduledItems();
      await this.deps.digest.runDueScheduledDigests();

      // Staggered polling: minimum 45-75s gap between external IG/TikTok poll calls
      const staggerGapMs = 45_000 + Math.floor(Math.random() * 30_000);
      if (Date.now() - this.lastScrapeDispatchedAt >= staggerGapMs) {
        await this.pollNextDueTarget();
      }
    } catch (err) {
      this.deps.logger.error({ err }, 'Scheduler tick error');
    } finally {
      this.tickRunning = false;
    }
  }

  async publishDueScheduledItems(): Promise<number> {
    const due = this.deps.repo.listDueScheduledItems();
    let count = 0;

    for (const item of due) {
      const destIds: number[] = item.scheduledDestinationsJson
        ? JSON.parse(item.scheduledDestinationsJson)
        : [];
      if (destIds.length === 0) continue;

      await this.deps.dispatcher.dispatchToMany(
        item.id,
        destIds.map((destinationId) => ({
          destinationId,
          deliveryType: 'scheduled',
          event: 'content.published',
          customCaption: item.scheduledCaption,
          mentionRoleId: item.scheduledMentionRoleId,
          actedByUserId: 'system:scheduler',
        })),
      );
      count++;
    }

    return count;
  }

  private computeNextCheckIso(target: TargetRecord, foundNewItems: boolean): string {
    const baseMin = Math.max(5, target.pollIntervalMin);
    const streak = foundNewItems ? 0 : Math.min(target.emptyPollStreak + 1, 6);
    const multiplier = foundNewItems ? 1 : Math.min(2.5, 1 + streak * 0.25);
    const jitterFactor = 0.85 + Math.random() * 0.35; // ±15-20%
    const nextMinutes = Math.min(60, Math.round(baseMin * multiplier * jitterFactor));
    return new Date(Date.now() + nextMinutes * 60_000).toISOString();
  }

  async pollNextDueTarget(): Promise<boolean> {
    const dueTargets = this.deps.repo.listDueTargets(['instagram', 'tiktok']);
    const candidate = dueTargets.find((t) => !this.deps.repo.isPlatformPaused(t.platform));
    if (!candidate) return false;

    this.lastScrapeDispatchedAt = Date.now();
    await this.pollTargetNow(candidate);
    return true;
  }

  async pollTargetNow(target: TargetRecord): Promise<{ ok: boolean; message: string }> {
    if (target.platform === 'wa') {
      if (!this.deps.waIngestor) return { ok: false, message: 'WA ingestor nonaktif' };
      return this.deps.waIngestor.syncSingleTarget(target.id, async (targetId, items) => {
        const latest = this.deps.repo.getTargetById(targetId) ?? target;
        await this.deps.traffic.handlePollBatch(latest, items);
      });
    }

    if (target.platform === 'tiktok') {
      const res = await this.deps.worker.pollTikTok({
        targetIdentifier: target.identifier,
        lastSeenCursor: target.lastSeenCursor,
      });

      if (res.status !== 'ok') {
        this.deps.repo.updateTarget(target.id, {
          lastCheckedAt: new Date().toISOString(),
          nextCheckAt: this.computeNextCheckIso(target, false),
        });
        return { ok: false, message: res.error_message ?? 'TikTok worker error' };
      }

      const normalized = res.items.map((i) => mapWorkerPayloadToNormalized(i, target.id));
      const batchRes = await this.deps.traffic.handlePollBatch(target, normalized);
      const foundNew = normalized.length > 0 && !batchRes.seeded;
      this.deps.repo.updateTarget(target.id, {
        lastCheckedAt: new Date().toISOString(),
        emptyPollStreak: foundNew ? 0 : target.emptyPollStreak + 1,
        nextCheckAt: this.computeNextCheckIso(target, foundNew),
      });
      return { ok: true, message: `TikTok ok (${normalized.length} item)` };
    }

    // Instagram with Burner Pool Rotation & Circuit Breaker
    const burner = this.deps.repo.selectNextActiveBurner('instagram');
    if (!burner) {
      const msg = 'Tidak ada akun tumbal IG berstatus ACTIVE (semua cooldown/challenge/belum ditambah).';
      this.deps.logger.warn({ target: target.identifier }, msg);
      await this.alertFn?.('⚠️ Pool Akun Tumbal IG Kosong', msg);
      this.deps.repo.updateTarget(target.id, {
        nextCheckAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
      return { ok: false, message: msg };
    }

    const sessionJson = this.deps.repo.decryptBurnerSession(burner);
    const res = await this.deps.worker.pollInstagram({
      targetIdentifier: target.identifier,
      contentTypes: target.contentTypes,
      lastSeenCursor: target.lastSeenCursor,
      lastStoryCursor: target.lastStoryCursor,
      sessionJson,
      proxyUrl: burner.proxyUrl,
    });

    if (res.status === 'cooldown') {
      const cooldownUntil = new Date(Date.now() + 90 * 60_000).toISOString();
      this.deps.repo.updateBurnerStatus(burner.id, 'cooldown', {
        cooldownUntil,
        lastError: res.error_message ?? '429 / Rate Limit',
      });
      await this.alertFn?.(
        `⏳ Akun Tumbal IG "${burner.label}" Cooldown`,
        `Terkena rate-limit (${res.error_message ?? '429'}). Diistirahatkan hingga ${cooldownUntil}.`,
      );
      this.deps.repo.updateTarget(target.id, {
        nextCheckAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      return { ok: false, message: `Burner ${burner.label} cooldown` };
    }

    if (res.status === 'challenge') {
      this.deps.repo.updateBurnerStatus(burner.id, 'challenge', {
        lastError: res.error_message ?? 'Challenge / Login Required',
      });
      await this.alertFn?.(
        `🚨 Akun Tumbal IG "${burner.label}" Butuh Tindakan`,
        `Status: **CHALLENGE/LOGIN REQUIRED** (${res.error_message ?? 'Unknown'}). Perbarui sesi via \`/account ig-add\`.`,
      );
      this.deps.repo.updateTarget(target.id, {
        nextCheckAt: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
      return { ok: false, message: `Burner ${burner.label} challenge` };
    }

    if (res.status !== 'ok') {
      this.deps.repo.updateTarget(target.id, {
        lastCheckedAt: new Date().toISOString(),
        nextCheckAt: this.computeNextCheckIso(target, false),
      });
      return { ok: false, message: res.error_message ?? 'IG worker error' };
    }

    const normalized = res.items.map((i) => mapWorkerPayloadToNormalized(i, target.id));
    const batchRes = await this.deps.traffic.handlePollBatch(target, normalized);
    const foundNew = normalized.length > 0 && !batchRes.seeded;
    this.deps.repo.updateTarget(target.id, {
      lastCheckedAt: new Date().toISOString(),
      emptyPollStreak: foundNew ? 0 : target.emptyPollStreak + 1,
      nextCheckAt: this.computeNextCheckIso(target, foundNew),
    });
    return { ok: true, message: `IG ok (${normalized.length} item via ${burner.label})` };
  }

  async runMaintenance(): Promise<void> {
    try {
      const pruneRes = await this.deps.vault.pruneExpiredAndOverQuota();
      this.deps.logger.info(pruneRes, 'Media Vault pruning complete');

      await fs.mkdir(this.deps.backupDir, { recursive: true });
      const stamp = new Date().toISOString().slice(0, 10);
      const backupFile = path.join(this.deps.backupDir, `bot-${stamp}.db`);
      await this.deps.repo.db.backup(backupFile);

      // Keep only last 7 daily SQLite backups
      const files = (await fs.readdir(this.deps.backupDir)).filter((f) => f.endsWith('.db')).sort();
      while (files.length > 7) {
        const oldest = files.shift()!;
        await fs.rm(path.join(this.deps.backupDir, oldest), { force: true });
      }

      await this.dashboardRefreshFn?.();
    } catch (err) {
      this.deps.logger.warn({ err }, 'Daily maintenance warning');
    }
  }
}
