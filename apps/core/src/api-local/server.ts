import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ContentType, Platform, ScrapedItemRecord } from '@keigo/contracts';
import type { TrafficController } from '../core/traffic-controller.js';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import { safeCompareSecret } from '../security/url-guard.js';
import type { MediaVaultService } from '../vault/media-vault.js';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizePublicItem(item: ScrapedItemRecord) {
  return {
    archive_code: item.archiveCode,
    platform: item.platform,
    content_type: item.contentType,
    author_name: item.authorName,
    caption: item.caption,
    source_url: item.sourceUrl,
    published_at: item.publishedAt,
    status: item.status,
  };
}

const ingestBodySchema = z.object({
  platform: z.enum(['wa', 'instagram', 'tiktok', 'manual']).default('manual'),
  contentType: z
    .enum([
      'wa_message',
      'ig_feed',
      'ig_carousel',
      'ig_reel',
      'ig_story',
      'ig_story_batch',
      'tiktok_video',
      'tiktok_slideshow',
      'manual_ingest',
    ])
    .default('manual_ingest'),
  nativeId: z.string().min(1),
  authorName: z.string().min(1),
  caption: z.string().default(''),
  sourceUrl: z.string().url().optional().nullable(),
  publishedAt: z.string().optional(),
  forceModeration: z.boolean().optional().default(true),
  destinationIds: z.array(z.number().int()).optional(),
});

export function buildLocalApiServer(deps: {
  repo: HubRepository;
  vault: MediaVaultService;
  traffic: TrafficController;
  logger: AppLogger;
  apiKey: string;
  isDiscordReady?: () => boolean;
}): FastifyInstance {
  const app = Fastify({ logger: false });

  const hasValidAuth = (req: any): boolean => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    if (!auth.startsWith('Bearer ')) return false;
    const token = auth.slice('Bearer '.length);
    return safeCompareSecret(token, deps.apiKey);
  };

  const requireAuth = async (req: any, reply: any) => {
    if (!hasValidAuth(req)) {
      return reply.code(401).send({ error: 'Unauthorized: invalid Bearer API key' });
    }
  };

  app.get('/health', async () => ({
    ok: true,
    service: 'keigo-hub-core',
    discordReady: deps.isDiscordReady ? deps.isDiscordReady() : null,
  }));

  app.get('/api/v1/status', { preHandler: requireAuth }, async () => {
    const counts = deps.repo.getDashboardCounts();
    const vaultStats = await deps.vault.getVaultStats();
    const burners = deps.repo.listBurnerAccounts('instagram').map((b) => ({
      id: b.id,
      label: b.label,
      status: b.status,
      hourlyReqCount: b.hourlyReqCount,
      cooldownUntil: b.cooldownUntil,
    }));
    return {
      ok: true,
      counts,
      vaultStats,
      burners,
      paused: {
        all: deps.repo.isPlatformPaused('all'),
        wa: deps.repo.isPlatformPaused('wa'),
        instagram: deps.repo.isPlatformPaused('instagram'),
        tiktok: deps.repo.isPlatformPaused('tiktok'),
      },
    };
  });

  app.get('/api/v1/feed', async (req) => {
    const q = req.query as { platform?: Platform; limit?: string };
    const limit = Math.min(Number(q.limit ?? 20) || 20, 100);
    const items = deps.repo.searchArchivedItems({
      platform: q.platform,
      status: 'published',
      limit,
    });

    return {
      items: items.map((item) => ({
        archive_code: item.archiveCode,
        platform: item.platform,
        content_type: item.contentType,
        author_name: item.authorName,
        caption: item.caption,
        source_url: item.sourceUrl,
        published_at: item.publishedAt,
        media: deps.repo
          .listMediaAssetsByItem(item.id)
          .filter((a) => !a.isPruned)
          .map((a) => ({
            id: a.id,
            type: a.mediaType,
            filename: a.filename,
            mime_type: a.mimeType,
            size_bytes: a.sizeBytes,
            url: `/api/v1/media/${a.id}`,
          })),
      })),
    };
  });

  app.get('/api/v1/items/:archiveCode', async (req, reply) => {
    const { archiveCode } = req.params as { archiveCode: string };
    const item = deps.repo.getItemByArchiveCode(archiveCode);
    if (!item) return reply.code(404).send({ error: 'Archive item not found' });

    const authed = hasValidAuth(req);
    if (!authed && item.status !== 'published') {
      return reply.code(404).send({ error: 'Archive item not found' });
    }

    const assets = deps.repo.listMediaAssetsByItem(item.id);
    return {
      item: authed ? item : sanitizePublicItem(item),
      media: assets.map((a) => ({
        id: a.id,
        type: a.mediaType,
        filename: a.filename,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        isPruned: a.isPruned,
        url: a.isPruned ? null : `/api/v1/media/${a.id}`,
      })),
    };
  });

  app.get('/api/v1/media/:assetId', async (req, reply) => {
    const { assetId } = req.params as { assetId: string };
    const numId = Number(assetId);
    if (!Number.isInteger(numId) || numId <= 0) {
      return reply.code(400).send({ error: 'Invalid media asset ID' });
    }
    const asset = deps.repo.getMediaAssetById(numId);
    if (!asset || asset.isPruned) return reply.code(404).send({ error: 'Media unavailable or pruned' });

    const parent = deps.repo.getItemById(asset.itemId);
    if (!parent || (!hasValidAuth(req) && parent.status !== 'published')) {
      return reply.code(404).send({ error: 'Media unavailable or pruned' });
    }

    const buf = await deps.vault.readAssetBuffer(asset);
    if (!buf) return reply.code(404).send({ error: 'Media file missing on disk' });
    const safeFilename = asset.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    reply.header('Content-Type', asset.mimeType);
    reply.header('Content-Disposition', `inline; filename="${safeFilename}"`);
    return reply.send(buf);
  });

  app.get('/feed.xml', async (req, reply) => {
    const q = req.query as { platform?: Platform; limit?: string };
    const limit = Math.min(Number(q.limit ?? 20) || 20, 50);
    const items = deps.repo.searchArchivedItems({
      platform: q.platform,
      status: 'published',
      limit,
    });

    const rssItems = items
      .map((item) => {
        const title = escapeXml(`[${item.platform.toUpperCase()}] ${item.authorName} (${item.archiveCode})`);
        const link = escapeXml(item.sourceUrl ?? `http://127.0.0.1/items/${item.archiveCode}`);
        const desc = escapeXml(item.caption);
        const pubDate = new Date(item.publishedAt).toUTCString();
        return `    <item>
      <title>${title}</title>
      <link>${link}</link>
      <guid isPermaLink="false">${escapeXml(item.archiveCode)}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${desc}</description>
    </item>`;
      })
      .join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Keigo Content Hub Feed</title>
    <link>http://127.0.0.1/</link>
    <description>Feed pengumuman terkurasi dari Keigo Content Hub</description>
${rssItems}
  </channel>
</rss>`;

    reply.header('Content-Type', 'application/rss+xml; charset=utf-8');
    return reply.send(xml);
  });

  app.post('/api/v1/ingest', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = ingestBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const b = parsed.data;
    const res = await deps.traffic.ingestItem(
      {
        platform: b.platform,
        contentType: b.contentType as ContentType,
        nativeId: b.nativeId,
        authorName: b.authorName,
        caption: b.caption,
        sourceUrl: b.sourceUrl ?? null,
        publishedAt: b.publishedAt ?? new Date().toISOString(),
        media: [],
      },
      {
        forceModeration: b.forceModeration,
        explicitDestinationIds: b.destinationIds,
      },
    );
    return reply.code(201).send({
      ok: true,
      duplicate: res.duplicate,
      archiveCode: res.item.archiveCode,
      status: res.item.status,
      routedAutoCount: res.routedAutoCount,
      queuedForReview: res.queuedForReview,
    });
  });

  return app;
}
