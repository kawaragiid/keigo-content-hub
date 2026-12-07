import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PublisherPlugin } from '@keigo/contracts';
import { buildLocalApiServer } from '../src/api-local/server.js';
import { DigestService } from '../src/core/digest.js';
import { DispatcherService } from '../src/core/dispatcher.js';
import { TrafficController } from '../src/core/traffic-controller.js';
import { openDatabase } from '../src/db/database.js';
import { HubRepository } from '../src/db/repositories.js';
import { createLogger } from '../src/logger.js';
import { LocalVaultStorage } from '../src/plugins/storage/local-vault.js';
import { MediaVaultService } from '../src/vault/media-vault.js';

const KEY = 'd'.repeat(64);
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('local API server (REST, RSS, Media, Ingest) and DigestService', () => {
  it('enforces Bearer auth on protected endpoints, serves JSON feed, media, RSS 2.0, and creates digests', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keigo-api-'));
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
    const eventsSent: string[] = [];
    const mockPub: PublisherPlugin = {
      type: 'outbound_webhook',
      async publish(ctx) {
        eventsSent.push(`${ctx.event}:${ctx.item.archiveCode}`);
        return { externalMessageId: `id_${ctx.item.archiveCode}`, deliveredAt: new Date().toISOString() };
      },
      async edit() {},
      async delete() {},
      async healthCheck(d) {
        return { ok: true, name: d.name, checkedAt: new Date().toISOString() };
      },
    };
    dispatcher.registerPublisher(mockPub);

    const traffic = new TrafficController(repo, vault, dispatcher, logger, {
      catchupAutoLimit: 3,
      catchupMaxItems: 10,
    });
    const digest = new DigestService(repo, traffic);
    const dest = repo.createDestination({
      type: 'outbound_webhook',
      name: 'web_dest',
      config: { url: 'http://127.0.0.1:9999/hook', secret: 's', mode: 'json' },
    });

    const item = repo.createScrapedItem({
      platform: 'instagram',
      contentType: 'ig_feed',
      nativeId: 'ig_101',
      contentHash: 'h_101',
      authorName: 'keigo_kowachann',
      caption: 'Pengumuman resmi #1',
      sourceUrl: 'https://instagram.com/p/101',
      publishedAt: new Date().toISOString(),
      status: 'published',
    });
    const savedAssets = await vault.ingestMediaForItem(item, [
      { type: 'image', filename: 'foto.png', mimeType: 'image/png', buffer: Buffer.from('PNG_BYTES') },
    ]);

    const app = buildLocalApiServer({
      repo,
      vault,
      traffic,
      logger,
      apiKey: 'secret-api-key',
      isDiscordReady: () => false,
    });

    // 0. Public /health check returns readiness without leaking secrets
    const healthRes = await app.inject({ method: 'GET', url: '/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json()).toEqual({
      ok: true,
      service: 'keigo-hub-core',
      discordReady: false,
    });

    // 1. Auth check on /api/v1/status & /api/v1/ingest
    const unauthStatus = await app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(unauthStatus.statusCode).toBe(401);

    const authStatus = await app.inject({
      method: 'GET',
      url: '/api/v1/status',
      headers: { authorization: 'Bearer secret-api-key' },
    });
    expect(authStatus.statusCode).toBe(200);
    expect(authStatus.json().ok).toBe(true);

    // 2. REST feed & media proxy
    const feedRes = await app.inject({ method: 'GET', url: '/api/v1/feed' });
    expect(feedRes.statusCode).toBe(200);
    const feedBody = feedRes.json();
    expect(feedBody.items).toHaveLength(1);
    expect(feedBody.items[0].archive_code).toBe(item.archiveCode);
    expect(feedBody.items[0].media[0].url).toBe(`/api/v1/media/${savedAssets[0].id}`);

    const mediaRes = await app.inject({ method: 'GET', url: `/api/v1/media/${savedAssets[0].id}` });
    expect(mediaRes.statusCode).toBe(200);
    expect(mediaRes.body).toBe('PNG_BYTES');

    // 3. RSS 2.0 XML feed
    const rssRes = await app.inject({ method: 'GET', url: '/feed.xml' });
    expect(rssRes.statusCode).toBe(200);
    expect(rssRes.headers['content-type']).toContain('application/rss+xml');
    expect(rssRes.body).toContain('<rss version="2.0">');
    expect(rssRes.body).toContain(item.archiveCode);

    // 4. Protected POST /api/v1/ingest
    const badIngest = await app.inject({
      method: 'POST',
      url: '/api/v1/ingest',
      payload: { nativeId: 'ext_1', authorName: 'Ext', caption: 'hi' },
    });
    expect(badIngest.statusCode).toBe(401);

    const okIngest = await app.inject({
      method: 'POST',
      url: '/api/v1/ingest',
      headers: { authorization: 'Bearer secret-api-key' },
      payload: {
        platform: 'manual',
        nativeId: 'ext_1',
        authorName: 'WebAdmin',
        caption: 'Manual push',
        forceModeration: false,
        destinationIds: [dest.id],
      },
    });
    expect(okIngest.statusCode).toBe(201);
    const extCode = okIngest.json().archiveCode;

    // 5. Digest creation combining multiple archive codes
    const digestRes = await digest.createManualDigest({
      title: 'Rekap Harian',
      archiveCodes: [item.archiveCode, extCode, 'ARC-9999'],
      destinationIds: [dest.id],
      actorId: 'admin_1',
    });
    expect(digestRes.ok).toBe(true);
    expect(digestRes.missingCodes).toEqual(['ARC-9999']);
    expect(eventsSent.some((e) => e.startsWith('digest.published:'))).toBe(true);

    await app.close();
    db.close();
  });
});
