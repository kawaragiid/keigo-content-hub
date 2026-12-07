import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedContent, PublisherPlugin } from '@keigo/contracts';
import { buildLocalApiServer } from '../src/api-local/server.js';
import { assertSecureConfig, loadConfig } from '../src/config.js';
import { DispatcherService } from '../src/core/dispatcher.js';
import { TrafficController } from '../src/core/traffic-controller.js';
import { openDatabase } from '../src/db/database.js';
import { HubRepository } from '../src/db/repositories.js';
import { isAdminChannel } from '../src/discord/rbac.js';
import { createLogger } from '../src/logger.js';
import { OutboundWebhookPublisher } from '../src/plugins/publishers/outbound-webhook.js';
import { LocalVaultStorage } from '../src/plugins/storage/local-vault.js';
import { assertSafeOutboundUrl, isSafeRegexPattern } from '../src/security/url-guard.js';
import { MediaVaultService } from '../src/vault/media-vault.js';

const KEY = 'e'.repeat(64);
const tmpDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length) {
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
  }
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('security & reliability audit fixes', () => {
  it('blocks SSRF URLs (loopback, private IP, metadata, file://) unless explicitly permitted', () => {
    expect(() => assertSafeOutboundUrl('file:///etc/passwd')).toThrow();
    expect(() => assertSafeOutboundUrl('http://127.0.0.1:8080/hook')).toThrow();
    expect(() => assertSafeOutboundUrl('http://localhost/hook')).toThrow();
    expect(() => assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/')).toThrow();
    expect(() => assertSafeOutboundUrl('http://10.0.0.5/hook')).toThrow();
    expect(() => assertSafeOutboundUrl('http://192.168.1.10/hook')).toThrow();
    expect(() => assertSafeOutboundUrl('http://[::1]:3000/hook')).toThrow();
    expect(() => assertSafeOutboundUrl('http://[::ffff:127.0.0.1]/hook')).toThrow();

    expect(assertSafeOutboundUrl('https://example.com/webhook').hostname).toBe('example.com');
    expect(assertSafeOutboundUrl('http://127.0.0.1:3000/hook', { allowPrivate: true }).hostname).toBe('127.0.0.1');
  });

  it('rejects weak/default secrets when DISCORD_TOKEN or production is set', () => {
    const weakCfg = loadConfig({ DISCORD_TOKEN: 'discord-tok' });
    expect(() => assertSecureConfig(weakCfg, {})).toThrow(/Konfigurasi keamanan belum siap/);

    const strongCfg = loadConfig({
      DISCORD_TOKEN: 'discord-tok',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      WORKER_SHARED_SECRET: 'super-strong-worker-secret-2026',
      LOCAL_API_KEY: 'super-strong-local-api-key-2026',
    });
    expect(() => assertSecureConfig(strongCfg, {})).not.toThrow();
  });

  it('fails closed in isAdminChannel when admin channels are unconfigured', () => {
    const unconfigured = loadConfig({});
    expect(isAdminChannel('123456789', unconfigured)).toBe(false);

    const configured = loadConfig({ ADMIN_CONTROL_CHANNEL_ID: '999' });
    expect(isAdminChannel('999', configured)).toBe(true);
    expect(isAdminChannel('888', configured)).toBe(false);
  });

  it('detects ReDoS nested quantifiers while allowing safe regex patterns', () => {
    expect(isSafeRegexPattern('(a+)+$')).toBe(false);
    expect(isSafeRegexPattern('([a-zA-Z]+)*')).toBe(false);
    expect(isSafeRegexPattern('a'.repeat(121))).toBe(false);
    expect(isSafeRegexPattern('endorse|paid promote')).toBe(true);
  });

  it('hides non-published items/media from unauthenticated Local API callers and sanitizes public item DTOs', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keigo-sec-api-'));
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
    const traffic = new TrafficController(repo, vault, dispatcher, logger, {
      catchupAutoLimit: 3,
      catchupMaxItems: 10,
    });

    const pendingItem = repo.createScrapedItem({
      platform: 'instagram',
      contentType: 'ig_feed',
      nativeId: 'sec_pending',
      contentHash: 'h_pending',
      authorName: 'secret_draft',
      caption: 'Draft belum disetujui',
      publishedAt: new Date().toISOString(),
      status: 'pending_review',
    });
    const pendingAsset = (
      await vault.ingestMediaForItem(pendingItem, [
        { type: 'image', filename: 'draft.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('DRAFT_IMG') },
      ])
    )[0];

    const pubItem = repo.createScrapedItem({
      platform: 'wa',
      contentType: 'wa_message',
      nativeId: 'sec_pub',
      contentHash: 'h_pub',
      authorName: 'resmi',
      caption: 'Sudah rilis',
      publishedAt: new Date().toISOString(),
      status: 'published',
      rawMetadata: { internalSecretNote: 'should-not-leak' },
    });

    const app = buildLocalApiServer({ repo, vault, traffic, logger, apiKey: 'strong-secret-key-1234' });

    expect((await app.inject({ method: 'GET', url: `/api/v1/items/${pendingItem.archiveCode}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/media/${pendingAsset.id}` })).statusCode).toBe(404);

    // Authorized caller sees pending item & media
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/items/${pendingItem.archiveCode}`,
          headers: { authorization: 'Bearer strong-secret-key-1234' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/media/${pendingAsset.id}`,
          headers: { authorization: 'Bearer strong-secret-key-1234' },
        })
      ).statusCode,
    ).toBe(200);

    // Public caller on published item does NOT receive internal fields
    const pubRes = await app.inject({ method: 'GET', url: `/api/v1/items/${pubItem.archiveCode}` });
    expect(pubRes.statusCode).toBe(200);
    const body = pubRes.json();
    expect(body.item.archive_code).toBe(pubItem.archiveCode);
    expect(body.item.rawMetadataJson).toBeUndefined();
    expect(body.item.lockOwnerId).toBeUndefined();

    await app.close();
    db.close();
  });

  it('enforces maxDownloadMb cap and cleans up worker tmp files after vaulting', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keigo-sec-vault-'));
    tmpDirs.push(dir);
    const workerTmpDir = path.join(dir, 'tmp');
    fs.mkdirSync(workerTmpDir, { recursive: true });
    const tmpFile = path.join(workerTmpDir, 'ig_tmp_1.jpg');
    fs.writeFileSync(tmpFile, Buffer.from('TEMP_IMAGE_DATA'));

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(2 * 1024 * 1024) });
      res.end(Buffer.alloc(2 * 1024 * 1024, 1));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;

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
      maxDownloadMb: 1,
      allowPrivateUrls: true,
      workerTmpDir,
    });

    const item = repo.createScrapedItem({
      platform: 'instagram',
      contentType: 'ig_feed',
      nativeId: 'tmp_1',
      contentHash: 'h_tmp_1',
      authorName: 'a',
      caption: 'c',
      publishedAt: new Date().toISOString(),
      status: 'ingested',
    });

    const assets = await vault.ingestMediaForItem(item, [
      { type: 'image', filename: 'ig_tmp_1.jpg', mimeType: 'image/jpeg', localPath: tmpFile },
    ]);
    expect(assets).toHaveLength(1);
    expect(fs.existsSync(tmpFile)).toBe(false); // worker tmp file cleaned up!

    await expect(
      vault.ingestMediaForItem(item, [
        { type: 'video', filename: 'huge.mp4', mimeType: 'video/mp4', sourceUrl: `http://127.0.0.1:${port}/huge.mp4` },
      ]),
    ).rejects.toThrow(/melebihi batas/);

    // Ensure SSRF blocks outbound webhook configured to 127.0.0.1 when allowPrivateUrls is false
    const pubBlocked = new OutboundWebhookPublisher(repo, vault, { allowPrivateUrls: false });
    const dest = repo.createDestination({
      type: 'outbound_webhook',
      name: 'ssrf_target',
      config: { url: `http://127.0.0.1:${port}/hook`, secret: 's', mode: 'json' },
    });
    const health = await pubBlocked.healthCheck(dest);
    expect(health.ok).toBe(false);
    expect(health.detail).toContain('SSRF guard');
    db.close();
  });

  it('tracks dual Feed & Story cursors independently and prevents false Catch-Up on duplicates', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keigo-dual-cursor-'));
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
    const traffic = new TrafficController(repo, vault, dispatcher, logger, {
      catchupAutoLimit: 2,
      catchupMaxItems: 5,
    });

    const target = repo.createTarget({
      platform: 'instagram',
      identifier: 'dual_user',
      mode: 'moderation',
      batchStories: false,
      contentTypes: ['ig_feed', 'ig_story'],
    });
    repo.updateTarget(target.id, { isSeeded: true, lastSeenCursor: 'feed_0', lastStoryCursor: 'story_0' });

    const firstBatch: NormalizedContent[] = [
      {
        platform: 'instagram',
        contentType: 'ig_feed',
        nativeId: 'feed_1',
        authorName: 'dual_user',
        caption: 'Feed 1',
        publishedAt: '2026-12-06T10:00:00Z',
        media: [],
      },
      {
        platform: 'instagram',
        contentType: 'ig_story',
        nativeId: 'story_1',
        authorName: 'dual_user',
        caption: 'Story 1',
        publishedAt: '2026-12-06T10:05:00Z',
        media: [],
      },
    ];

    await traffic.handlePollBatch(repo.getTargetById(target.id)!, firstBatch);
    const updated1 = repo.getTargetById(target.id)!;
    expect(updated1.lastSeenCursor).toBe('feed_1');
    expect(updated1.lastStoryCursor).toBe('story_1');

    // Re-poll with 4 duplicates + 1 new item -> must NOT trigger catch-up alert!
    let catchupCalls = 0;
    traffic.onCatchupAlert(async () => {
      catchupCalls++;
    });

    const repeatPlusOne: NormalizedContent[] = [
      ...firstBatch,
      ...firstBatch,
      {
        platform: 'instagram',
        contentType: 'ig_story',
        nativeId: 'story_2',
        authorName: 'dual_user',
        caption: 'Story 2',
        publishedAt: '2026-12-06T10:10:00Z',
        media: [],
      },
    ];
    const res2 = await traffic.handlePollBatch(updated1, repeatPlusOne);
    expect(res2.catchupTriggered).toBe(false);
    expect(catchupCalls).toBe(0);
    expect(res2.processed).toHaveLength(1);
    const updated2 = repo.getTargetById(target.id)!;
    expect(updated2.lastSeenCursor).toBe('feed_1'); // unchanged
    expect(updated2.lastStoryCursor).toBe('story_2'); // updated
    db.close();
  });

  it('schedules retries in background without blocking caller when backgroundRetries=true', async () => {
    const db = openDatabase(':memory:');
    const repo = new HubRepository(db, KEY);
    const logger = createLogger('error');

    let attempts = 0;
    const dispatcher = new DispatcherService(repo, logger, {
      throttleMs: 0,
      retryDelaysMs: [25, 25],
      backgroundRetries: true,
    });
    const fakePub: PublisherPlugin = {
      type: 'outbound_webhook',
      async publish(ctx) {
        attempts++;
        if (attempts < 2) throw new Error('Transient 503');
        return { externalMessageId: `ok_${ctx.item.archiveCode}`, deliveredAt: new Date().toISOString() };
      },
      async edit() {},
      async delete() {},
      async healthCheck(d) {
        return { ok: true, name: d.name, checkedAt: new Date().toISOString() };
      },
    };
    dispatcher.registerPublisher(fakePub);

    const dest = repo.createDestination({
      type: 'outbound_webhook',
      name: 'bg_dest',
      config: { url: 'https://example.com/hook', secret: 'sec', mode: 'json' },
    });
    const item = repo.createScrapedItem({
      platform: 'manual',
      contentType: 'manual_ingest',
      nativeId: 'bg_1',
      contentHash: 'h_bg_1',
      authorName: 'bg',
      caption: 'bg test',
      publishedAt: new Date().toISOString(),
      status: 'ingested',
    });

    const res = await dispatcher.dispatchWithRetry({
      itemId: item.id,
      destinationId: dest.id,
      deliveryType: 'auto',
      event: 'content.published',
    });
    expect(res.ok).toBe(false);
    expect(res.retryScheduled).toBe(true);
    expect(attempts).toBe(1);

    await new Promise((r) => setTimeout(r, 80));
    expect(attempts).toBe(2);
    expect(repo.getItemById(item.id)?.status).toBe('published');
    expect(repo.listUnresolvedDlq()).toHaveLength(0);

    dispatcher.stop();
    db.close();
  });
});
