import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DispatcherService } from '../src/core/dispatcher.js';
import { buildSafeAllowedMentions, renderTemplate } from '../src/core/template-renderer.js';
import { openDatabase } from '../src/db/database.js';
import { HubRepository } from '../src/db/repositories.js';
import { createLogger } from '../src/logger.js';
import { OutboundWebhookPublisher } from '../src/plugins/publishers/outbound-webhook.js';
import { LocalVaultStorage } from '../src/plugins/storage/local-vault.js';
import { verifyWebhookSignature } from '../src/security/crypto.js';
import { MediaVaultService } from '../src/vault/media-vault.js';

const KEY = 'c'.repeat(64);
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

describe('dispatcher, outbound push webhook, DLQ, reshare, and vault pruning', () => {
  it('renders templates safely and blocks @everyone/@here injection', () => {
    const allowed = buildSafeAllowedMentions('998877');
    expect(allowed).toEqual({ parse: [], roles: ['998877'] });

    const tpl = {
      id: 1,
      name: 'official',
      header: '📢 **UPDATE**',
      bodyFormat: '{{caption}}\nSumber: {{source_name}}',
      footer: 'Kode: {{archive_code}}',
      autoThread: false,
      autoReactions: [],
      createdAt: '',
    };
    const rendered = renderTemplate(tpl, {
      archiveCode: 'ARC-0042',
      authorName: 'Keigo',
      caption: '@everyone Cek info baru!',
      contentType: 'ig_reel',
      platform: 'instagram',
      sourceUrl: 'https://instagram.com/reel/abc',
    });
    expect(rendered.renderedText).toContain('📢 **UPDATE**');
    expect(rendered.renderedText).toContain('Kode: ARC-0042');
  });

  it('sends signed multipart push webhook, syncs edit/recall, handles DLQ retry, reshare, and prunes vault', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keigo-disp-'));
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

    const received: Array<{
      event: string;
      sigValid: boolean;
      rawBody: string;
      isMultipart: boolean;
    }> = [];
    let failNextRequests = 0;
    const secret = 'push-hmac-secret';

    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const bodyBuf = Buffer.concat(chunks);
      const bodyStr = bodyBuf.toString('utf8');

      if (failNextRequests > 0) {
        failNextRequests--;
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('temporary error');
        return;
      }

      const contentType = String(req.headers['content-type'] ?? '');
      const ts = String(req.headers['x-hub-timestamp'] ?? '');
      const sig = String(req.headers['x-hub-signature-256'] ?? '');
      const event = String(req.headers['x-hub-event'] ?? '');

      let rawPayload = bodyStr;
      const isMultipart = contentType.includes('multipart/form-data');
      if (isMultipart) {
        const match = bodyStr.match(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/);
        if (match) rawPayload = match[1];
      }

      const sigValid = verifyWebhookSignature(secret, ts, rawPayload, sig);
      received.push({ event, sigValid, rawBody: bodyStr, isMultipart });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: `remote_${received.length}` }));
    });
    servers.push(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;

    const dispatcher = new DispatcherService(repo, logger, {
      throttleMs: 0,
      retryDelaysMs: [5, 10],
    });
    dispatcher.registerPublisher(
      new OutboundWebhookPublisher(repo, vault, { allowPrivateUrls: true }),
    );

    const dest = repo.createDestination({
      type: 'outbound_webhook',
      name: 'web_api',
      config: { url: `http://127.0.0.1:${port}/hook`, secret, mode: 'multipart' },
    });

    const item = repo.createScrapedItem({
      platform: 'tiktok',
      contentType: 'tiktok_video',
      nativeId: 'tt_99',
      contentHash: 'hash_99',
      authorName: 'kawaragihere',
      caption: 'Caption awal',
      sourceUrl: 'https://tiktok.com/@kawaragihere/video/99',
      publishedAt: new Date().toISOString(),
      status: 'ingested',
    });

    await vault.ingestMediaForItem(item, [
      {
        type: 'image',
        filename: 'slide.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('FAKE_JPEG_DATA_123456'),
      },
    ]);

    // 1. Multipart Push Publish
    const pubRes = await dispatcher.dispatchWithRetry({
      itemId: item.id,
      destinationId: dest.id,
      deliveryType: 'auto',
      event: 'content.published',
    });
    expect(pubRes.ok).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].event).toBe('content.published');
    expect(received[0].isMultipart).toBe(true);
    expect(received[0].sigValid).toBe(true);
    expect(received[0].rawBody).toContain('FAKE_JPEG_DATA_123456');

    // 2. Edit & Recall sync
    const editRes = await dispatcher.editPublishedPost(item.archiveCode, 'Caption revisi', 'admin_1');
    expect(editRes.updatedCount).toBe(1);
    expect(received[1].event).toBe('content.updated');
    expect(received[1].sigValid).toBe(true);

    const recallRes = await dispatcher.recallPublishedPost(item.archiveCode, 'admin_1');
    expect(recallRes.recalledCount).toBe(1);
    expect(received[2].event).toBe('content.deleted');
    expect(received[2].sigValid).toBe(true);

    // 3. Retry -> DLQ -> Manual Retry
    failNextRequests = 3; // initial + 2 retries fail
    const dlqAlerts: number[] = [];
    dispatcher.onDeadLetter(async (job) => {
      dlqAlerts.push(job.id);
    });
    const failRes = await dispatcher.dispatchWithRetry({
      itemId: item.id,
      destinationId: dest.id,
      deliveryType: 'reshare',
      event: 'content.reshared',
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.dlqJob).toBeDefined();
    expect(dlqAlerts).toEqual([failRes.dlqJob!.id]);

    const retryOk = await dispatcher.retryDeadLetterJob(failRes.dlqJob!.id, 'admin_1');
    expect(retryOk.ok).toBe(true);
    expect(received[3].event).toBe('content.reshared');
    expect(repo.listUnresolvedDlq()).toHaveLength(0);

    // 4. Reshare from vault
    const reshare = await dispatcher.reshareItem(item.archiveCode, [dest.id], { actorId: 'admin_2' });
    expect(reshare.succeeded).toBe(1);
    expect(received[4].event).toBe('content.reshared');

    // 5. Vault retention & quota pruning preserves SQLite metadata
    const pruneRes = await vault.pruneExpiredAndOverQuota({
      nowMs: Date.now() + 25 * 86400_000,
    });
    expect(pruneRes.prunedCount).toBe(1);
    const prunedAssets = repo.listMediaAssetsByItem(item.id);
    expect(prunedAssets[0].isPruned).toBe(true);
    expect(repo.getItemByArchiveCode(item.archiveCode)?.caption).toBe('Caption revisi');
    db.close();
  });
});
