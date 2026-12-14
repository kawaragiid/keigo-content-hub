import type Database from 'better-sqlite3';
import type {
  AuditLogRecord,
  BurnerAccountRecord,
  BurnerStatus,
  ContentType,
  DeadLetterJobRecord,
  DeliveryLogRecord,
  DeliveryStatus,
  DeliveryType,
  DestinationConfigDiscord,
  DestinationConfigOutbound,
  DestinationRecord,
  DestinationType,
  DigestScheduleRecord,
  ItemStatus,
  MediaAssetRecord,
  Platform,
  RoutingRuleRecord,
  ScrapedItemRecord,
  SeedMode,
  TargetMode,
  TargetRecord,
  TemplateRecord,
} from '@keigo/contracts';
import { decryptSecret, encryptSecret } from '../security/crypto.js';

function nowIso(): string {
  return new Date().toISOString();
}

function mapTarget(row: any): TargetRecord {
  return {
    id: row.id,
    platform: row.platform,
    identifier: row.identifier,
    displayName: row.display_name,
    avatarUrl: row.avatar_url ?? null,
    mode: row.mode,
    seedMode: row.seed_mode,
    seedCount: row.seed_count,
    batchStories: Boolean(row.batch_stories),
    contentTypes: JSON.parse(row.content_types_json),
    pollIntervalMin: row.poll_interval_min,
    nextCheckAt: row.next_check_at ?? null,
    lastCheckedAt: row.last_checked_at ?? null,
    lastSeenCursor: row.last_seen_cursor ?? null,
    lastStoryCursor: row.last_story_cursor ?? null,
    emptyPollStreak: row.empty_poll_streak,
    isSeeded: Boolean(row.is_seeded),
    isEnabled: Boolean(row.is_enabled),
    createdAt: row.created_at,
  };
}

function mapTemplate(row: any): TemplateRecord {
  return {
    id: row.id,
    name: row.name,
    header: row.header,
    bodyFormat: row.body_format,
    footer: row.footer,
    autoThread: Boolean(row.auto_thread),
    autoReactions: JSON.parse(row.auto_reactions_json),
    createdAt: row.created_at,
  };
}

function mapDestination(row: any): DestinationRecord {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    configEncJson: row.config_enc_json,
    templateId: row.template_id ?? null,
    isEnabled: Boolean(row.is_enabled),
    createdAt: row.created_at,
  };
}

function mapRule(row: any): RoutingRuleRecord {
  return {
    id: row.id,
    targetId: row.target_id,
    contentTypeFilter: row.content_type_filter,
    destinationId: row.destination_id,
    modeOverride: row.mode_override ?? null,
    includeKeywords: JSON.parse(row.include_keywords_json),
    excludeKeywords: JSON.parse(row.exclude_keywords_json),
    mentionRoleId: row.mention_role_id ?? null,
    isEnabled: Boolean(row.is_enabled),
    createdAt: row.created_at,
  };
}

function mapBurner(row: any): BurnerAccountRecord {
  return {
    id: row.id,
    platform: row.platform,
    label: row.label,
    sessionBlobEnc: row.session_blob_enc,
    proxyUrl: row.proxy_url ?? null,
    status: row.status,
    cooldownUntil: row.cooldown_until ?? null,
    hourlyReqCount: row.hourly_req_count,
    hourlyWindowStart: row.hourly_window_start ?? null,
    lastUsedAt: row.last_used_at ?? null,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
  };
}

function mapItem(row: any): ScrapedItemRecord {
  return {
    id: row.id,
    archiveCode: row.archive_code,
    targetId: row.target_id ?? null,
    platform: row.platform,
    contentType: row.content_type,
    nativeId: row.native_id,
    contentHash: row.content_hash,
    batchGroupId: row.batch_group_id ?? null,
    authorName: row.author_name,
    authorAvatarUrl: row.author_avatar_url ?? null,
    caption: row.caption,
    sourceUrl: row.source_url ?? null,
    publishedAt: row.published_at,
    status: row.status,
    isCatchup: Boolean(row.is_catchup),
    queueMessageId: row.queue_message_id ?? null,
    lockOwnerId: row.lock_owner_id ?? null,
    lockExpiresAt: row.lock_expires_at ?? null,
    scheduledFor: row.scheduled_for ?? null,
    scheduledDestinationsJson: row.scheduled_destinations_json ?? null,
    scheduledCaption: row.scheduled_caption ?? null,
    scheduledMentionRoleId: row.scheduled_mention_role_id ?? null,
    rawMetadataJson: row.raw_metadata_json ?? null,
    createdAt: row.created_at,
  };
}

function mapAsset(row: any): MediaAssetRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    sortOrder: row.sort_order,
    mediaType: row.media_type,
    storageDriver: row.storage_driver,
    filename: row.filename,
    mimeType: row.mime_type,
    localPath: row.local_path,
    thumbPath: row.thumb_path ?? null,
    sizeBytes: row.size_bytes,
    isCompressed: Boolean(row.is_compressed),
    exceedsLimit: Boolean(row.exceeds_limit),
    isPruned: Boolean(row.is_pruned),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function mapDelivery(row: any): DeliveryLogRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    destinationId: row.destination_id,
    deliveryType: row.delivery_type,
    externalMessageId: row.external_message_id ?? null,
    actedByUserId: row.acted_by_user_id ?? null,
    customCaption: row.custom_caption ?? null,
    mentionRoleId: row.mention_role_id ?? null,
    status: row.status,
    errorMessage: row.error_message ?? null,
    deliveredAt: row.delivered_at,
  };
}

function mapDlq(row: any): DeadLetterJobRecord {
  return {
    id: row.id,
    jobType: row.job_type,
    itemId: row.item_id ?? null,
    destinationId: row.destination_id ?? null,
    payloadJson: row.payload_json,
    errorMessage: row.error_message,
    attempts: row.attempts,
    dlqMessageId: row.dlq_message_id ?? null,
    resolvedAt: row.resolved_at ?? null,
    createdAt: row.created_at,
  };
}

function mapDigestSchedule(row: any): DigestScheduleRecord {
  return {
    id: row.id,
    name: row.name,
    cronOrIntervalMinutes: row.interval_minutes,
    destinationIds: JSON.parse(row.destination_ids_json),
    platformFilter: row.platform_filter,
    lastRunAt: row.last_run_at ?? null,
    nextRunAt: row.next_run_at ?? null,
    isEnabled: Boolean(row.is_enabled),
    createdAt: row.created_at,
  };
}

export class HubRepository {
  constructor(
    public readonly db: Database.Database,
    private readonly encryptionKey: string,
  ) {}

  // --- SYSTEM CONFIG ---
  getConfig(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM system_config WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  setConfig(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO system_config (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, nowIso());
  }

  getNumberConfig(key: string, fallback: number): number {
    const val = this.getConfig(key);
    if (val === null) return fallback;
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  isPlatformPaused(platform: 'wa' | 'instagram' | 'tiktok' | 'all'): boolean {
    if (this.getConfig('paused_all') === 'true') return true;
    if (platform === 'all') return false;
    return this.getConfig(`paused_${platform}`) === 'true';
  }

  setPlatformPaused(platform: 'wa' | 'instagram' | 'tiktok' | 'all', paused: boolean): void {
    this.setConfig(platform === 'all' ? 'paused_all' : `paused_${platform}`, String(paused));
  }

  generateArchiveCode(): string {
    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare("SELECT value FROM system_config WHERE key = 'archive_seq'")
        .get() as { value: string } | undefined;
      const next = (row ? Number(row.value) : 0) + 1;
      this.db
        .prepare(
          `INSERT INTO system_config (key, value, updated_at)
           VALUES ('archive_seq', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(String(next), nowIso());
      return `ARC-${String(next).padStart(4, '0')}`;
    });
    return tx();
  }

  // --- AUDIT LOGS ---
  addAuditLog(actorId: string, action: string, payload: Record<string, unknown> = {}): AuditLogRecord {
    const createdAt = nowIso();
    const payloadJson = JSON.stringify(payload);
    const info = this.db
      .prepare(
        `INSERT INTO audit_logs (actor_id, action, payload_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(actorId, action, payloadJson, createdAt);
    return {
      id: Number(info.lastInsertRowid),
      actorId,
      action,
      payloadJson,
      createdAt,
    };
  }

  listAuditLogs(limit = 25): AuditLogRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
      .all(limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      actorId: r.actor_id,
      action: r.action,
      payloadJson: r.payload_json,
      createdAt: r.created_at,
    }));
  }

  // --- TARGETS ---
  createTarget(input: {
    platform: 'wa' | 'instagram' | 'tiktok';
    identifier: string;
    displayName?: string;
    avatarUrl?: string | null;
    mode?: TargetMode;
    seedMode?: SeedMode;
    seedCount?: number;
    batchStories?: boolean;
    contentTypes: ContentType[];
    pollIntervalMin?: number;
  }): TargetRecord {
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO targets (
          platform, identifier, display_name, avatar_url, mode, seed_mode, seed_count,
          batch_stories, content_types_json, poll_interval_min, next_check_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.platform,
        input.identifier.trim(),
        (input.displayName ?? input.identifier).trim(),
        input.avatarUrl ?? null,
        input.mode ?? 'moderation',
        input.seedMode ?? 'cursor_only',
        input.seedCount ?? 5,
        input.batchStories === false ? 0 : 1,
        JSON.stringify(input.contentTypes),
        input.pollIntervalMin ?? 25,
        createdAt,
        createdAt,
      );
    return this.getTargetById(Number(info.lastInsertRowid))!;
  }

  getTargetById(id: number): TargetRecord | null {
    const row = this.db.prepare('SELECT * FROM targets WHERE id = ?').get(id);
    return row ? mapTarget(row) : null;
  }

  getTargetByPlatformIdentifier(platform: 'wa' | 'instagram' | 'tiktok', identifier: string): TargetRecord | null {
    const row = this.db
      .prepare('SELECT * FROM targets WHERE platform = ? AND LOWER(identifier) = LOWER(?)')
      .get(platform, identifier.trim());
    return row ? mapTarget(row) : null;
  }

  listTargets(platform?: 'wa' | 'instagram' | 'tiktok'): TargetRecord[] {
    const rows = platform
      ? this.db.prepare('SELECT * FROM targets WHERE platform = ? ORDER BY id ASC').all(platform)
      : this.db.prepare('SELECT * FROM targets ORDER BY id ASC').all();
    return rows.map(mapTarget);
  }

  listDueTargets(platforms: Array<'instagram' | 'tiktok'>, now = nowIso()): TargetRecord[] {
    const placeholders = platforms.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT * FROM targets
         WHERE is_enabled = 1
           AND platform IN (${placeholders})
           AND (next_check_at IS NULL OR next_check_at <= ?)
         ORDER BY COALESCE(next_check_at, '1970-01-01') ASC`,
      )
      .all(...platforms, now);
    return rows.map(mapTarget);
  }

  updateTarget(
    id: number,
    patch: Partial<{
      identifier: string;
      displayName: string;
      avatarUrl: string | null;
      mode: TargetMode;
      seedMode: SeedMode;
      seedCount: number;
      batchStories: boolean;
      contentTypes: ContentType[];
      pollIntervalMin: number;
      nextCheckAt: string | null;
      lastCheckedAt: string | null;
      lastSeenCursor: string | null;
      lastStoryCursor: string | null;
      emptyPollStreak: number;
      isSeeded: boolean;
      isEnabled: boolean;
    }>,
  ): TargetRecord | null {
    const current = this.getTargetById(id);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE targets SET
          identifier = ?,
          display_name = ?,
          avatar_url = ?,
          mode = ?,
          seed_mode = ?,
          seed_count = ?,
          batch_stories = ?,
          content_types_json = ?,
          poll_interval_min = ?,
          next_check_at = ?,
          last_checked_at = ?,
          last_seen_cursor = ?,
          last_story_cursor = ?,
          empty_poll_streak = ?,
          is_seeded = ?,
          is_enabled = ?
         WHERE id = ?`,
      )
      .run(
        patch.identifier ?? current.identifier,
        patch.displayName ?? current.displayName,
        patch.avatarUrl !== undefined ? patch.avatarUrl : current.avatarUrl,
        patch.mode ?? current.mode,
        patch.seedMode ?? current.seedMode,
        patch.seedCount ?? current.seedCount,
        patch.batchStories !== undefined ? (patch.batchStories ? 1 : 0) : current.batchStories ? 1 : 0,
        JSON.stringify(patch.contentTypes ?? current.contentTypes),
        patch.pollIntervalMin ?? current.pollIntervalMin,
        patch.nextCheckAt !== undefined ? patch.nextCheckAt : current.nextCheckAt,
        patch.lastCheckedAt !== undefined ? patch.lastCheckedAt : current.lastCheckedAt,
        patch.lastSeenCursor !== undefined ? patch.lastSeenCursor : current.lastSeenCursor,
        patch.lastStoryCursor !== undefined ? patch.lastStoryCursor : current.lastStoryCursor,
        patch.emptyPollStreak ?? current.emptyPollStreak,
        patch.isSeeded !== undefined ? (patch.isSeeded ? 1 : 0) : current.isSeeded ? 1 : 0,
        patch.isEnabled !== undefined ? (patch.isEnabled ? 1 : 0) : current.isEnabled ? 1 : 0,
        id,
      );
    return this.getTargetById(id);
  }

  deleteTarget(id: number): boolean {
    const info = this.db.prepare('DELETE FROM targets WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // --- TEMPLATES ---
  createTemplate(input: {
    name: string;
    header?: string;
    bodyFormat?: string;
    footer?: string;
    autoThread?: boolean;
    autoReactions?: string[];
  }): TemplateRecord {
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO templates (name, header, body_format, footer, auto_thread, auto_reactions_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.name.trim(),
        input.header ?? '',
        input.bodyFormat ?? '{{caption}}',
        input.footer ?? '',
        input.autoThread ? 1 : 0,
        JSON.stringify(input.autoReactions ?? []),
        createdAt,
      );
    return this.getTemplateById(Number(info.lastInsertRowid))!;
  }

  upsertTemplate(input: {
    name: string;
    header?: string;
    bodyFormat?: string;
    footer?: string;
    autoThread?: boolean;
    autoReactions?: string[];
  }): TemplateRecord {
    const existing = this.getTemplateByName(input.name);
    if (!existing) return this.createTemplate(input);
    this.db
      .prepare(
        `UPDATE templates SET header = ?, body_format = ?, footer = ?, auto_thread = ?, auto_reactions_json = ?
         WHERE id = ?`,
      )
      .run(
        input.header ?? existing.header,
        input.bodyFormat ?? existing.bodyFormat,
        input.footer ?? existing.footer,
        input.autoThread !== undefined ? (input.autoThread ? 1 : 0) : existing.autoThread ? 1 : 0,
        JSON.stringify(input.autoReactions ?? existing.autoReactions),
        existing.id,
      );
    return this.getTemplateById(existing.id)!;
  }

  getTemplateById(id: number): TemplateRecord | null {
    const row = this.db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    return row ? mapTemplate(row) : null;
  }

  getTemplateByName(name: string): TemplateRecord | null {
    const row = this.db.prepare('SELECT * FROM templates WHERE name = ?').get(name.trim());
    return row ? mapTemplate(row) : null;
  }

  listTemplates(): TemplateRecord[] {
    return this.db.prepare('SELECT * FROM templates ORDER BY id ASC').all().map(mapTemplate);
  }

  // --- DESTINATIONS ---
  createDestination(input: {
    type: DestinationType;
    name: string;
    config: DestinationConfigDiscord | DestinationConfigOutbound;
    templateId?: number | null;
  }): DestinationRecord {
    const enc = encryptSecret(JSON.stringify(input.config), this.encryptionKey);
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO destinations (type, name, config_enc_json, template_id, is_enabled, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      )
      .run(input.type, input.name.trim(), enc, input.templateId ?? null, createdAt);
    return this.getDestinationById(Number(info.lastInsertRowid))!;
  }

  decryptDestinationConfig<T = DestinationConfigDiscord | DestinationConfigOutbound>(
    dest: DestinationRecord,
  ): T {
    return JSON.parse(decryptSecret(dest.configEncJson, this.encryptionKey)) as T;
  }

  getDestinationById(id: number): DestinationRecord | null {
    const row = this.db.prepare('SELECT * FROM destinations WHERE id = ?').get(id);
    return row ? mapDestination(row) : null;
  }

  getDestinationByName(name: string): DestinationRecord | null {
    const row = this.db.prepare('SELECT * FROM destinations WHERE name = ?').get(name.trim());
    return row ? mapDestination(row) : null;
  }

  listDestinations(onlyEnabled = false): DestinationRecord[] {
    const rows = onlyEnabled
      ? this.db.prepare('SELECT * FROM destinations WHERE is_enabled = 1 ORDER BY id ASC').all()
      : this.db.prepare('SELECT * FROM destinations ORDER BY id ASC').all();
    return rows.map(mapDestination);
  }

  updateDestinationTemplate(destinationId: number, templateId: number | null): void {
    this.db.prepare('UPDATE destinations SET template_id = ? WHERE id = ?').run(templateId, destinationId);
  }

  updateDestinationConfig(
    destinationId: number,
    config: DestinationConfigDiscord | DestinationConfigOutbound,
  ): void {
    const enc = encryptSecret(JSON.stringify(config), this.encryptionKey);
    this.db.prepare('UPDATE destinations SET config_enc_json = ? WHERE id = ?').run(enc, destinationId);
  }

  deleteDestination(id: number): boolean {
    const info = this.db.prepare('DELETE FROM destinations WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // --- ROUTING RULES ---
  createRoutingRule(input: {
    targetId: number;
    contentTypeFilter?: ContentType | '*';
    destinationId: number;
    modeOverride?: TargetMode | null;
    includeKeywords?: string[];
    excludeKeywords?: string[];
    mentionRoleId?: string | null;
  }): RoutingRuleRecord {
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO routing_rules (
          target_id, content_type_filter, destination_id, mode_override,
          include_keywords_json, exclude_keywords_json, mention_role_id, is_enabled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        input.targetId,
        input.contentTypeFilter ?? '*',
        input.destinationId,
        input.modeOverride ?? null,
        JSON.stringify(input.includeKeywords ?? []),
        JSON.stringify(input.excludeKeywords ?? []),
        input.mentionRoleId ?? null,
        createdAt,
      );
    return this.getRoutingRuleById(Number(info.lastInsertRowid))!;
  }

  getRoutingRuleById(id: number): RoutingRuleRecord | null {
    const row = this.db.prepare('SELECT * FROM routing_rules WHERE id = ?').get(id);
    return row ? mapRule(row) : null;
  }

  listRoutingRules(targetId?: number): RoutingRuleRecord[] {
    const rows = targetId !== undefined
      ? this.db.prepare('SELECT * FROM routing_rules WHERE target_id = ? ORDER BY id ASC').all(targetId)
      : this.db.prepare('SELECT * FROM routing_rules ORDER BY id ASC').all();
    return rows.map(mapRule);
  }

  deleteRoutingRule(id: number): boolean {
    const info = this.db.prepare('DELETE FROM routing_rules WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // --- BURNER ACCOUNTS ---
  upsertBurnerAccount(input: {
    platform: 'instagram' | 'wa';
    label: string;
    sessionPlaintext: string;
    proxyUrl?: string | null;
  }): BurnerAccountRecord {
    const enc = encryptSecret(input.sessionPlaintext, this.encryptionKey);
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO burner_accounts (platform, label, session_blob_enc, proxy_url, status, created_at)
         VALUES (?, ?, ?, ?, 'active', ?)
         ON CONFLICT(label) DO UPDATE SET
           session_blob_enc = excluded.session_blob_enc,
           proxy_url = excluded.proxy_url,
           status = 'active',
           cooldown_until = NULL,
           last_error = NULL`,
      )
      .run(input.platform, input.label.trim(), enc, input.proxyUrl ?? null, now);
    const row = this.db.prepare('SELECT * FROM burner_accounts WHERE label = ?').get(input.label.trim());
    return mapBurner(row);
  }

  decryptBurnerSession(account: BurnerAccountRecord): string {
    return decryptSecret(account.sessionBlobEnc, this.encryptionKey);
  }

  listBurnerAccounts(platform?: 'instagram' | 'wa'): BurnerAccountRecord[] {
    const rows = platform
      ? this.db.prepare('SELECT * FROM burner_accounts WHERE platform = ? ORDER BY id ASC').all(platform)
      : this.db.prepare('SELECT * FROM burner_accounts ORDER BY id ASC').all();
    return rows.map(mapBurner);
  }

  selectNextActiveBurner(platform: 'instagram', maxHourlyReqs = 35): BurnerAccountRecord | null {
    const now = new Date();
    const nowStr = now.toISOString();
    const oneHourAgo = new Date(now.getTime() - 3600_000).toISOString();

    // Auto-recover expired cooldowns
    this.db
      .prepare(
        `UPDATE burner_accounts
         SET status = 'active', cooldown_until = NULL
         WHERE platform = ? AND status = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= ?`,
      )
      .run(platform, nowStr);

    // Reset expired hourly windows
    this.db
      .prepare(
        `UPDATE burner_accounts
         SET hourly_req_count = 0, hourly_window_start = ?
         WHERE platform = ? AND (hourly_window_start IS NULL OR hourly_window_start <= ?)`,
      )
      .run(nowStr, platform, oneHourAgo);

    const row = this.db
      .prepare(
        `SELECT * FROM burner_accounts
         WHERE platform = ? AND status = 'active' AND hourly_req_count < ?
         ORDER BY COALESCE(last_used_at, '1970-01-01') ASC, hourly_req_count ASC
         LIMIT 1`,
      )
      .get(platform, maxHourlyReqs);

    if (!row) return null;
    const acc = mapBurner(row);
    this.db
      .prepare(
        `UPDATE burner_accounts
         SET hourly_req_count = hourly_req_count + 1,
             hourly_window_start = COALESCE(hourly_window_start, ?),
             last_used_at = ?
         WHERE id = ?`,
      )
      .run(nowStr, nowStr, acc.id);
    return mapBurner(this.db.prepare('SELECT * FROM burner_accounts WHERE id = ?').get(acc.id));
  }

  updateBurnerStatus(
    id: number,
    status: BurnerStatus,
    options?: { cooldownUntil?: string | null; lastError?: string | null },
  ): BurnerAccountRecord | null {
    this.db
      .prepare(
        `UPDATE burner_accounts
         SET status = ?, cooldown_until = ?, last_error = ?
         WHERE id = ?`,
      )
      .run(status, options?.cooldownUntil ?? null, options?.lastError ?? null, id);
    const row = this.db.prepare('SELECT * FROM burner_accounts WHERE id = ?').get(id);
    return row ? mapBurner(row) : null;
  }

  // --- SCRAPED ITEMS & LOCKS ---
  findDuplicateItem(
    platform: Platform,
    targetId: number | null,
    nativeId: string,
    contentHash?: string,
  ): ScrapedItemRecord | null {
    const byNative =
      targetId !== null
        ? this.db
            .prepare(
              'SELECT * FROM scraped_items WHERE platform = ? AND target_id = ? AND native_id = ? LIMIT 1',
            )
            .get(platform, targetId, nativeId)
        : this.db
            .prepare('SELECT * FROM scraped_items WHERE platform = ? AND native_id = ? LIMIT 1')
            .get(platform, nativeId);
    if (byNative) return mapItem(byNative);

    if (contentHash) {
      const byHash = this.db
        .prepare('SELECT * FROM scraped_items WHERE platform = ? AND content_hash = ? LIMIT 1')
        .get(platform, contentHash);
      if (byHash) return mapItem(byHash);
    }
    return null;
  }

  createScrapedItem(input: {
    archiveCode?: string;
    targetId?: number | null;
    platform: Platform;
    contentType: ContentType;
    nativeId: string;
    contentHash: string;
    batchGroupId?: string | null;
    authorName: string;
    authorAvatarUrl?: string | null;
    caption: string;
    sourceUrl?: string | null;
    publishedAt: string;
    status: ItemStatus;
    isCatchup?: boolean;
    rawMetadata?: Record<string, unknown>;
  }): ScrapedItemRecord {
    const archiveCode = input.archiveCode ?? this.generateArchiveCode();
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO scraped_items (
          archive_code, target_id, platform, content_type, native_id, content_hash,
          batch_group_id, author_name, author_avatar_url, caption, source_url,
          published_at, status, is_catchup, raw_metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        archiveCode,
        input.targetId ?? null,
        input.platform,
        input.contentType,
        input.nativeId,
        input.contentHash,
        input.batchGroupId ?? null,
        input.authorName,
        input.authorAvatarUrl ?? null,
        input.caption,
        input.sourceUrl ?? null,
        input.publishedAt,
        input.status,
        input.isCatchup ? 1 : 0,
        input.rawMetadata ? JSON.stringify(input.rawMetadata) : null,
        createdAt,
      );
    return this.getItemById(Number(info.lastInsertRowid))!;
  }

  getItemById(id: number): ScrapedItemRecord | null {
    const row = this.db.prepare('SELECT * FROM scraped_items WHERE id = ?').get(id);
    return row ? mapItem(row) : null;
  }

  getItemByArchiveCode(archiveCode: string): ScrapedItemRecord | null {
    const row = this.db
      .prepare('SELECT * FROM scraped_items WHERE UPPER(archive_code) = UPPER(?)')
      .get(archiveCode.trim());
    return row ? mapItem(row) : null;
  }

  updateItemStatus(id: number, status: ItemStatus, queueMessageId?: string | null): void {
    if (queueMessageId !== undefined) {
      this.db
        .prepare('UPDATE scraped_items SET status = ?, queue_message_id = ? WHERE id = ?')
        .run(status, queueMessageId, id);
    } else {
      this.db.prepare('UPDATE scraped_items SET status = ? WHERE id = ?').run(status, id);
    }
  }

  updateItemCaption(id: number, caption: string): void {
    this.db.prepare('UPDATE scraped_items SET caption = ? WHERE id = ?').run(caption, id);
  }

  scheduleItem(
    id: number,
    input: {
      scheduledFor: string;
      destinationIds: number[];
      caption?: string | null;
      mentionRoleId?: string | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE scraped_items
         SET status = 'scheduled',
             scheduled_for = ?,
             scheduled_destinations_json = ?,
             scheduled_caption = ?,
             scheduled_mention_role_id = ?,
             lock_owner_id = NULL,
             lock_expires_at = NULL
         WHERE id = ?`,
      )
      .run(
        input.scheduledFor,
        JSON.stringify(input.destinationIds),
        input.caption ?? null,
        input.mentionRoleId ?? null,
        id,
      );
  }

  listDueScheduledItems(now = nowIso()): ScrapedItemRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scraped_items
         WHERE status = 'scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= ?
         ORDER BY scheduled_for ASC`,
      )
      .all(now);
    return rows.map(mapItem);
  }

  acquireItemLock(itemId: number, userId: string, ttlMs = 300_000): { acquired: boolean; lockedBy: string | null } {
    const tx = this.db.transaction(() => {
      const now = new Date();
      const nowStr = now.toISOString();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      const info = this.db
        .prepare(
          `UPDATE scraped_items
           SET lock_owner_id = ?, lock_expires_at = ?
           WHERE id = ?
             AND (lock_owner_id IS NULL OR lock_owner_id = ? OR lock_expires_at IS NULL OR lock_expires_at < ?)`,
        )
        .run(userId, expiresAt, itemId, userId, nowStr);

      if (info.changes > 0) {
        return { acquired: true, lockedBy: userId };
      }
      const current = this.getItemById(itemId);
      return { acquired: false, lockedBy: current?.lockOwnerId ?? null };
    });
    return tx();
  }

  releaseItemLock(itemId: number, userId: string, force = false): boolean {
    const info = force
      ? this.db
          .prepare('UPDATE scraped_items SET lock_owner_id = NULL, lock_expires_at = NULL WHERE id = ?')
          .run(itemId)
      : this.db
          .prepare(
            'UPDATE scraped_items SET lock_owner_id = NULL, lock_expires_at = NULL WHERE id = ? AND lock_owner_id = ?',
          )
          .run(itemId, userId);
    return info.changes > 0;
  }

  listPendingQueue(limit = 20): ScrapedItemRecord[] {
    return this.db
      .prepare("SELECT * FROM scraped_items WHERE status = 'pending_review' ORDER BY id ASC LIMIT ?")
      .all(limit)
      .map(mapItem);
  }

  listScheduledQueue(limit = 20): ScrapedItemRecord[] {
    return this.db
      .prepare("SELECT * FROM scraped_items WHERE status = 'scheduled' ORDER BY scheduled_for ASC LIMIT ?")
      .all(limit)
      .map(mapItem);
  }

  searchArchivedItems(filters: {
    platform?: Platform;
    targetId?: number;
    query?: string;
    status?: ItemStatus;
    days?: number;
    limit?: number;
  }): ScrapedItemRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.platform) {
      clauses.push('platform = ?');
      params.push(filters.platform);
    }
    if (filters.targetId !== undefined) {
      clauses.push('target_id = ?');
      params.push(filters.targetId);
    }
    if (filters.status) {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters.query && filters.query.trim()) {
      clauses.push('(caption LIKE ? OR author_name LIKE ? OR archive_code LIKE ?)');
      const q = `%${filters.query.trim()}%`;
      params.push(q, q, q);
    }
    if (filters.days !== undefined && filters.days > 0) {
      const since = new Date(Date.now() - filters.days * 86400_000).toISOString();
      clauses.push('created_at >= ?');
      params.push(since);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(filters.limit ?? 20, 100);
    params.push(limit);

    const rows = this.db
      .prepare(`SELECT * FROM scraped_items ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params);
    return rows.map(mapItem);
  }

  getDashboardCounts(): {
    targetsTotal: number;
    targetsEnabled: number;
    pendingQueue: number;
    scheduledQueue: number;
    publishedLast24h: number;
    unresolvedDlq: number;
  } {
    const since24h = new Date(Date.now() - 86400_000).toISOString();
    const targetsTotal = (this.db.prepare('SELECT COUNT(*) as c FROM targets').get() as any).c;
    const targetsEnabled = (this.db.prepare('SELECT COUNT(*) as c FROM targets WHERE is_enabled = 1').get() as any).c;
    const pendingQueue = (
      this.db.prepare("SELECT COUNT(*) as c FROM scraped_items WHERE status = 'pending_review'").get() as any
    ).c;
    const scheduledQueue = (
      this.db.prepare("SELECT COUNT(*) as c FROM scraped_items WHERE status = 'scheduled'").get() as any
    ).c;
    const publishedLast24h = (
      this.db
        .prepare("SELECT COUNT(*) as c FROM delivery_logs WHERE status IN ('sent', 'edited') AND delivered_at >= ?")
        .get(since24h) as any
    ).c;
    const unresolvedDlq = (
      this.db.prepare('SELECT COUNT(*) as c FROM dead_letter_jobs WHERE resolved_at IS NULL').get() as any
    ).c;

    return {
      targetsTotal,
      targetsEnabled,
      pendingQueue,
      scheduledQueue,
      publishedLast24h,
      unresolvedDlq,
    };
  }

  // --- MEDIA ASSETS ---
  createMediaAsset(input: {
    itemId: number;
    sortOrder: number;
    mediaType: 'image' | 'video' | 'document';
    storageDriver: string;
    filename: string;
    mimeType: string;
    localPath: string;
    thumbPath?: string | null;
    sizeBytes: number;
    isCompressed?: boolean;
    exceedsLimit?: boolean;
    expiresAt: string;
  }): MediaAssetRecord {
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO media_assets (
          item_id, sort_order, media_type, storage_driver, filename, mime_type,
          local_path, thumb_path, size_bytes, is_compressed, exceeds_limit, is_pruned, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        input.itemId,
        input.sortOrder,
        input.mediaType,
        input.storageDriver,
        input.filename,
        input.mimeType,
        input.localPath,
        input.thumbPath ?? null,
        input.sizeBytes,
        input.isCompressed ? 1 : 0,
        input.exceedsLimit ? 1 : 0,
        input.expiresAt,
        createdAt,
      );
    return this.getMediaAssetById(Number(info.lastInsertRowid))!;
  }

  getMediaAssetById(id: number): MediaAssetRecord | null {
    const row = this.db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id);
    return row ? mapAsset(row) : null;
  }

  listMediaAssetsByItem(itemId: number): MediaAssetRecord[] {
    return this.db
      .prepare('SELECT * FROM media_assets WHERE item_id = ? ORDER BY sort_order ASC')
      .all(itemId)
      .map(mapAsset);
  }

  listUnprunedAssetsOldestFirst(): MediaAssetRecord[] {
    return this.db
      .prepare('SELECT * FROM media_assets WHERE is_pruned = 0 ORDER BY created_at ASC, id ASC')
      .all()
      .map(mapAsset);
  }

  markMediaAssetPruned(id: number): void {
    this.db.prepare('UPDATE media_assets SET is_pruned = 1 WHERE id = ?').run(id);
  }

  // --- DELIVERY LOGS ---
  createDeliveryLog(input: {
    itemId: number;
    destinationId: number;
    deliveryType: DeliveryType;
    externalMessageId?: string | null;
    actedByUserId?: string | null;
    customCaption?: string | null;
    mentionRoleId?: string | null;
    status: DeliveryStatus;
    errorMessage?: string | null;
    deliveredAt?: string;
  }): DeliveryLogRecord {
    const deliveredAt = input.deliveredAt ?? nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO delivery_logs (
          item_id, destination_id, delivery_type, external_message_id, acted_by_user_id,
          custom_caption, mention_role_id, status, error_message, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.itemId,
        input.destinationId,
        input.deliveryType,
        input.externalMessageId ?? null,
        input.actedByUserId ?? null,
        input.customCaption ?? null,
        input.mentionRoleId ?? null,
        input.status,
        input.errorMessage ?? null,
        deliveredAt,
      );
    return mapDelivery(this.db.prepare('SELECT * FROM delivery_logs WHERE id = ?').get(Number(info.lastInsertRowid)));
  }

  listDeliveriesForItem(itemId: number): DeliveryLogRecord[] {
    return this.db
      .prepare('SELECT * FROM delivery_logs WHERE item_id = ? ORDER BY id ASC')
      .all(itemId)
      .map(mapDelivery);
  }

  updateDeliveryStatus(id: number, status: DeliveryStatus, customCaption?: string | null): void {
    if (customCaption !== undefined) {
      this.db
        .prepare('UPDATE delivery_logs SET status = ?, custom_caption = ? WHERE id = ?')
        .run(status, customCaption, id);
    } else {
      this.db.prepare('UPDATE delivery_logs SET status = ? WHERE id = ?').run(status, id);
    }
  }

  // --- DEAD LETTER QUEUE ---
  createDeadLetterJob(input: {
    jobType: 'dispatch' | 'media_ingest' | 'digest';
    itemId?: number | null;
    destinationId?: number | null;
    payload: Record<string, unknown>;
    errorMessage: string;
    attempts: number;
  }): DeadLetterJobRecord {
    const createdAt = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO dead_letter_jobs (
          job_type, item_id, destination_id, payload_json, error_message, attempts, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.jobType,
        input.itemId ?? null,
        input.destinationId ?? null,
        JSON.stringify(input.payload),
        input.errorMessage,
        input.attempts,
        createdAt,
      );
    return this.getDeadLetterJobById(Number(info.lastInsertRowid))!;
  }

  getDeadLetterJobById(id: number): DeadLetterJobRecord | null {
    const row = this.db.prepare('SELECT * FROM dead_letter_jobs WHERE id = ?').get(id);
    return row ? mapDlq(row) : null;
  }

  setDeadLetterMessageId(id: number, messageId: string): void {
    this.db.prepare('UPDATE dead_letter_jobs SET dlq_message_id = ? WHERE id = ?').run(messageId, id);
  }

  resolveDeadLetterJob(id: number): void {
    this.db.prepare('UPDATE dead_letter_jobs SET resolved_at = ? WHERE id = ?').run(nowIso(), id);
  }

  listUnresolvedDlq(limit = 20): DeadLetterJobRecord[] {
    return this.db
      .prepare('SELECT * FROM dead_letter_jobs WHERE resolved_at IS NULL ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map(mapDlq);
  }

  // --- DIGEST SCHEDULES ---
  createDigestSchedule(input: {
    name: string;
    intervalMinutes: number;
    destinationIds: number[];
    platformFilter?: Platform | '*';
  }): DigestScheduleRecord {
    const createdAt = nowIso();
    const nextRunAt = new Date(Date.now() + input.intervalMinutes * 60_000).toISOString();
    const info = this.db
      .prepare(
        `INSERT INTO digest_schedules (name, interval_minutes, destination_ids_json, platform_filter, next_run_at, is_enabled, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        input.name.trim(),
        input.intervalMinutes,
        JSON.stringify(input.destinationIds),
        input.platformFilter ?? '*',
        nextRunAt,
        createdAt,
      );
    return mapDigestSchedule(
      this.db.prepare('SELECT * FROM digest_schedules WHERE id = ?').get(Number(info.lastInsertRowid)),
    );
  }

  listDueDigestSchedules(now = nowIso()): DigestScheduleRecord[] {
    return this.db
      .prepare(
        `SELECT * FROM digest_schedules
         WHERE is_enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?)`,
      )
      .all(now)
      .map(mapDigestSchedule);
  }

  markDigestScheduleRan(id: number, intervalMinutes: number): void {
    const now = new Date();
    const next = new Date(now.getTime() + intervalMinutes * 60_000).toISOString();
    this.db
      .prepare('UPDATE digest_schedules SET last_run_at = ?, next_run_at = ? WHERE id = ?')
      .run(now.toISOString(), next, id);
  }

  // --- KAWARAGI ARCADE & JP-RPG ---
  getOrCreateGamePlayer(userId: string, username: string): GamePlayerRecord {
    const cleanName = (username || 'Petualang').trim().slice(0, 60);
    const existing = this.db.prepare('SELECT * FROM game_players WHERE user_id = ?').get(userId) as Record<string, any> | undefined;
    if (existing) {
      if (existing.username !== cleanName) {
        this.db.prepare('UPDATE game_players SET username = ?, updated_at = ? WHERE user_id = ?').run(cleanName, nowIso(), userId);
        existing.username = cleanName;
      }
      return mapGamePlayer(existing);
    }
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO game_players (user_id, username, updated_at)
         VALUES (?, ?, ?)`,
      )
      .run(userId, cleanName, now);
    const created = this.db.prepare('SELECT * FROM game_players WHERE user_id = ?').get(userId) as Record<string, any>;
    return mapGamePlayer(created);
  }

  saveGamePlayer(player: GamePlayerRecord): GamePlayerRecord {
    const updatedAt = nowIso();
    this.db
      .prepare(
        `UPDATE game_players SET
          username = ?,
          yen = ?,
          xp = ?,
          level = ?,
          hp = ?,
          max_hp = ?,
          atk = ?,
          def = ?,
          potions = ?,
          weapon = ?,
          armor = ?,
          streak = ?,
          last_daily_date = ?,
          quiz_score = ?,
          shiritori_streak = ?,
          monsters_defeated = ?,
          gacha_items_json = ?,
          active_battle_json = ?,
          updated_at = ?
        WHERE user_id = ?`,
      )
      .run(
        player.username,
        Math.max(0, Math.floor(player.yen)),
        Math.max(0, Math.floor(player.xp)),
        Math.max(1, Math.floor(player.level)),
        Math.max(0, Math.min(Math.floor(player.hp), Math.floor(player.maxHp))),
        Math.max(50, Math.floor(player.maxHp)),
        Math.max(5, Math.floor(player.atk)),
        Math.max(1, Math.floor(player.def)),
        Math.max(0, Math.floor(player.potions)),
        player.weapon,
        player.armor,
        Math.max(0, Math.floor(player.streak)),
        player.lastDailyDate ?? null,
        Math.max(0, Math.floor(player.quizScore)),
        Math.max(0, Math.floor(player.shiritoriStreak)),
        Math.max(0, Math.floor(player.monstersDefeated)),
        JSON.stringify(player.gachaItems ?? []),
        player.activeBattle ? JSON.stringify(player.activeBattle) : null,
        updatedAt,
        player.userId,
      );
    const row = this.db.prepare('SELECT * FROM game_players WHERE user_id = ?').get(player.userId) as Record<string, any>;
    return mapGamePlayer(row);
  }

  getGameLeaderboard(sortBy: 'level' | 'yen' | 'quiz' = 'level', limit = 10): GamePlayerRecord[] {
    const orderSql =
      sortBy === 'yen'
        ? 'yen DESC, level DESC, xp DESC'
        : sortBy === 'quiz'
          ? 'quiz_score DESC, shiritori_streak DESC, yen DESC'
          : 'level DESC, xp DESC, monsters_defeated DESC';
    const rows = this.db
      .prepare(`SELECT * FROM game_players ORDER BY ${orderSql} LIMIT ?`)
      .all(limit) as Record<string, any>[];
    return rows.map(mapGamePlayer);
  }
}

export interface ActiveBattleState {
  enemyName: string;
  enemyEmoji: string;
  enemyLevel: number;
  enemyHp: number;
  enemyMaxHp: number;
  enemyAtk: number;
  enemyDef: number;
  rewardYen: number;
  rewardXp: number;
  isBoss: boolean;
  skillCd: number;
  turn: number;
  lastLog: string;
}

export interface GamePlayerRecord {
  userId: string;
  username: string;
  yen: number;
  xp: number;
  level: number;
  hp: number;
  maxHp: number;
  atk: number;
  def: number;
  potions: number;
  weapon: string;
  armor: string;
  streak: number;
  lastDailyDate: string | null;
  quizScore: number;
  shiritoriStreak: number;
  monstersDefeated: number;
  gachaItems: string[];
  activeBattle: ActiveBattleState | null;
  updatedAt: string;
}

function mapGamePlayer(row: Record<string, any>): GamePlayerRecord {
  let gachaItems: string[] = [];
  try {
    const parsed = JSON.parse(String(row.gacha_items_json ?? '[]'));
    if (Array.isArray(parsed)) gachaItems = parsed.map(String);
  } catch {
    gachaItems = [];
  }
  let activeBattle: ActiveBattleState | null = null;
  if (row.active_battle_json) {
    try {
      activeBattle = JSON.parse(String(row.active_battle_json)) as ActiveBattleState;
    } catch {
      activeBattle = null;
    }
  }
  return {
    userId: String(row.user_id),
    username: String(row.username),
    yen: Number(row.yen ?? 0),
    xp: Number(row.xp ?? 0),
    level: Number(row.level ?? 1),
    hp: Number(row.hp ?? 100),
    maxHp: Number(row.max_hp ?? 100),
    atk: Number(row.atk ?? 15),
    def: Number(row.def ?? 6),
    potions: Number(row.potions ?? 0),
    weapon: String(row.weapon ?? 'Bokken Kayu'),
    armor: String(row.armor ?? 'Yukata Pelancong'),
    streak: Number(row.streak ?? 0),
    lastDailyDate: row.last_daily_date ? String(row.last_daily_date) : null,
    quizScore: Number(row.quiz_score ?? 0),
    shiritoriStreak: Number(row.shiritori_streak ?? 0),
    monstersDefeated: Number(row.monsters_defeated ?? 0),
    gachaItems,
    activeBattle,
    updatedAt: String(row.updated_at),
  };
}
