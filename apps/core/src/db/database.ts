import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrateDatabase(db);
  return db;
}

export function migrateDatabase(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL CHECK(platform IN ('wa', 'instagram', 'tiktok')),
      identifier TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      mode TEXT NOT NULL DEFAULT 'moderation' CHECK(mode IN ('auto', 'moderation')),
      seed_mode TEXT NOT NULL DEFAULT 'cursor_only' CHECK(seed_mode IN ('cursor_only', 'archive_last_n')),
      seed_count INTEGER NOT NULL DEFAULT 5,
      batch_stories INTEGER NOT NULL DEFAULT 1,
      content_types_json TEXT NOT NULL,
      poll_interval_min INTEGER NOT NULL DEFAULT 25,
      next_check_at TEXT,
      last_checked_at TEXT,
      last_seen_cursor TEXT,
      last_story_cursor TEXT,
      empty_poll_streak INTEGER NOT NULL DEFAULT 0,
      is_seeded INTEGER NOT NULL DEFAULT 0,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      UNIQUE(platform, identifier)
    );

    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      header TEXT NOT NULL DEFAULT '',
      body_format TEXT NOT NULL DEFAULT '{{caption}}',
      footer TEXT NOT NULL DEFAULT '',
      auto_thread INTEGER NOT NULL DEFAULT 0,
      auto_reactions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS destinations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK(type IN ('discord_webhook', 'outbound_webhook')),
      name TEXT NOT NULL UNIQUE,
      config_enc_json TEXT NOT NULL,
      template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routing_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      content_type_filter TEXT NOT NULL DEFAULT '*',
      destination_id INTEGER NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
      mode_override TEXT CHECK(mode_override IN ('auto', 'moderation')),
      include_keywords_json TEXT NOT NULL DEFAULT '[]',
      exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
      mention_role_id TEXT,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS burner_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL CHECK(platform IN ('instagram', 'wa')),
      label TEXT NOT NULL UNIQUE,
      session_blob_enc TEXT NOT NULL,
      proxy_url TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'cooldown', 'challenge', 'disabled')),
      cooldown_until TEXT,
      hourly_req_count INTEGER NOT NULL DEFAULT 0,
      hourly_window_start TEXT,
      last_used_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scraped_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      archive_code TEXT NOT NULL UNIQUE,
      target_id INTEGER REFERENCES targets(id) ON DELETE SET NULL,
      platform TEXT NOT NULL,
      content_type TEXT NOT NULL,
      native_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      batch_group_id TEXT,
      author_name TEXT NOT NULL,
      author_avatar_url TEXT,
      caption TEXT NOT NULL DEFAULT '',
      source_url TEXT,
      published_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ingested' CHECK(status IN ('ingested', 'pending_review', 'scheduled', 'published', 'rejected', 'filtered', 'archived')),
      is_catchup INTEGER NOT NULL DEFAULT 0,
      queue_message_id TEXT,
      lock_owner_id TEXT,
      lock_expires_at TEXT,
      scheduled_for TEXT,
      scheduled_destinations_json TEXT,
      scheduled_caption TEXT,
      scheduled_mention_role_id TEXT,
      raw_metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_items_dedup ON scraped_items(platform, target_id, native_id);
    CREATE INDEX IF NOT EXISTS idx_items_hash ON scraped_items(content_hash);
    CREATE INDEX IF NOT EXISTS idx_items_status ON scraped_items(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_items_scheduled ON scraped_items(status, scheduled_for);

    CREATE TABLE IF NOT EXISTS media_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      media_type TEXT NOT NULL CHECK(media_type IN ('image', 'video', 'document')),
      storage_driver TEXT NOT NULL DEFAULT 'local-vault',
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      local_path TEXT NOT NULL,
      thumb_path TEXT,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      is_compressed INTEGER NOT NULL DEFAULT 0,
      exceeds_limit INTEGER NOT NULL DEFAULT 0,
      is_pruned INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_assets_item ON media_assets(item_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_assets_prune ON media_assets(is_pruned, expires_at, created_at);

    CREATE TABLE IF NOT EXISTS delivery_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES scraped_items(id) ON DELETE CASCADE,
      destination_id INTEGER NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
      delivery_type TEXT NOT NULL CHECK(delivery_type IN ('auto', 'approved', 'scheduled', 'reshare', 'digest')),
      external_message_id TEXT,
      acted_by_user_id TEXT,
      custom_caption TEXT,
      mention_role_id TEXT,
      status TEXT NOT NULL DEFAULT 'sent' CHECK(status IN ('sent', 'edited', 'recalled', 'failed')),
      error_message TEXT,
      delivered_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_delivery_item ON delivery_logs(item_id);

    CREATE TABLE IF NOT EXISTS dead_letter_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_type TEXT NOT NULL CHECK(job_type IN ('dispatch', 'media_ingest', 'digest')),
      item_id INTEGER REFERENCES scraped_items(id) ON DELETE SET NULL,
      destination_id INTEGER REFERENCES destinations(id) ON DELETE SET NULL,
      payload_json TEXT NOT NULL,
      error_message TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      dlq_message_id TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS digest_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      interval_minutes INTEGER NOT NULL,
      destination_ids_json TEXT NOT NULL,
      platform_filter TEXT NOT NULL DEFAULT '*',
      last_run_at TEXT,
      next_run_at TEXT,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS game_players (
      user_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      yen INTEGER NOT NULL DEFAULT 150,
      xp INTEGER NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 1,
      hp INTEGER NOT NULL DEFAULT 100,
      max_hp INTEGER NOT NULL DEFAULT 100,
      atk INTEGER NOT NULL DEFAULT 15,
      def INTEGER NOT NULL DEFAULT 6,
      potions INTEGER NOT NULL DEFAULT 2,
      weapon TEXT NOT NULL DEFAULT 'Bokken Kayu',
      armor TEXT NOT NULL DEFAULT 'Yukata Pelancong',
      streak INTEGER NOT NULL DEFAULT 0,
      last_daily_date TEXT,
      quiz_score INTEGER NOT NULL DEFAULT 0,
      shiritori_streak INTEGER NOT NULL DEFAULT 0,
      monsters_defeated INTEGER NOT NULL DEFAULT 0,
      gacha_items_json TEXT NOT NULL DEFAULT '[]',
      active_battle_json TEXT,
      updated_at TEXT NOT NULL
    );

    INSERT OR IGNORE INTO system_config (key, value, updated_at)
    VALUES ('archive_seq', '0', datetime('now'));
  `);

  const targetCols = db.prepare('PRAGMA table_info(targets)').all() as Array<{ name: string }>;
  if (!targetCols.some((c) => c.name === 'last_story_cursor')) {
    db.exec('ALTER TABLE targets ADD COLUMN last_story_cursor TEXT');
  }
}
