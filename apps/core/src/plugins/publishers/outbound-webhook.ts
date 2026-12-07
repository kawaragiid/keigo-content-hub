import crypto from 'node:crypto';
import type {
  DeleteContext,
  DestinationConfigOutbound,
  DestinationRecord,
  EditContext,
  PluginHealth,
  PublishContext,
  PublishResult,
  PublisherPlugin,
  WebhookEventType,
} from '@keigo/contracts';
import type { HubRepository } from '../../db/repositories.js';
import { signWebhookPayload } from '../../security/crypto.js';
import { assertSafeOutboundUrl } from '../../security/url-guard.js';
import type { MediaVaultService } from '../../vault/media-vault.js';
import { renderTemplate } from '../../core/template-renderer.js';

export class OutboundWebhookPublisher implements PublisherPlugin {
  public readonly type = 'outbound_webhook' as const;

  constructor(
    private readonly repo: HubRepository,
    private readonly vault: MediaVaultService,
    private readonly options: { allowPrivateUrls?: boolean } = {},
  ) {}

  private getConfig(destination: DestinationRecord): DestinationConfigOutbound {
    return this.repo.decryptDestinationConfig<DestinationConfigOutbound>(destination);
  }

  private buildPayload(
    ctx: PublishContext,
    event: WebhookEventType,
    captionText: string,
  ): Record<string, unknown> {
    return {
      event,
      archive_code: ctx.item.archiveCode,
      platform: ctx.item.platform,
      content_type: ctx.item.contentType,
      source: {
        target_id: ctx.item.targetId,
        identifier: ctx.sourceDisplayName ?? ctx.item.authorName,
        display_name: ctx.item.authorName,
        source_url: ctx.item.sourceUrl,
      },
      content: {
        caption: captionText,
        original_caption: ctx.item.caption,
        published_at: ctx.item.publishedAt,
      },
      media: ctx.assets
        .filter((a) => !a.isPruned)
        .map((a, idx) => ({
          index: idx,
          id: a.id,
          type: a.mediaType,
          filename: a.filename,
          mime_type: a.mimeType,
          size_bytes: a.sizeBytes,
          part_name: `media_${idx}`,
        })),
      delivery: {
        type: ctx.deliveryType,
        acted_by: ctx.actedByUserId ?? null,
        delivered_at: new Date().toISOString(),
      },
    };
  }

  private async sendSignedRequest(
    cfg: DestinationConfigOutbound,
    event: WebhookEventType,
    payloadObj: Record<string, unknown>,
    files: Array<{ partName: string; filename: string; mimeType: string; buffer: Buffer }>,
  ): Promise<PublishResult> {
    const safeUrl = assertSafeOutboundUrl(cfg.url, {
      allowPrivate: this.options.allowPrivateUrls,
    });
    const rawPayload = JSON.stringify(payloadObj);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const deliveryId = crypto.randomUUID();
    const signature = signWebhookPayload(cfg.secret, timestamp, rawPayload);

    const headers: Record<string, string> = {
      ...(cfg.customHeaders ?? {}),
      'X-Hub-Event': event,
      'X-Hub-Delivery': deliveryId,
      'X-Hub-Timestamp': timestamp,
      'X-Hub-Signature-256': signature,
    };

    let body: string | FormData;
    if (cfg.mode === 'multipart' && files.length > 0) {
      const form = new FormData();
      form.append('payload', rawPayload);
      for (const file of files) {
        const blob = new Blob([new Uint8Array(file.buffer)], { type: file.mimeType });
        form.append(file.partName, blob, file.filename);
      }
      body = form;
    } else {
      headers['Content-Type'] = 'application/json';
      body = rawPayload;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs ?? 20_000);
    try {
      const res = await fetch(safeUrl.toString(), {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Outbound webhook HTTP ${res.status}: ${text.slice(0, 300)}`);
      }

      let remoteId: string | null = deliveryId;
      try {
        const parsed = JSON.parse(text);
        if (parsed && (parsed.id || parsed.messageId)) {
          remoteId = String(parsed.id ?? parsed.messageId);
        }
      } catch {
        // plain text response is fine
      }

      return {
        externalMessageId: remoteId,
        deliveredAt: new Date().toISOString(),
        metadata: { deliveryId, status: res.status },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async publish(ctx: PublishContext): Promise<PublishResult> {
    const cfg = this.getConfig(ctx.destination);
    const { renderedText } = renderTemplate(ctx.template, ctx.item, {
      customCaption: ctx.customCaption,
      maxLength: 8000,
    });
    const payload = this.buildPayload(ctx, ctx.event, renderedText);

    const files: Array<{ partName: string; filename: string; mimeType: string; buffer: Buffer }> = [];
    if (cfg.mode === 'multipart') {
      let idx = 0;
      for (const asset of ctx.assets) {
        if (asset.isPruned) continue;
        const buf = await this.vault.readAssetBuffer(asset);
        if (buf) {
          files.push({
            partName: `media_${idx}`,
            filename: asset.filename,
            mimeType: asset.mimeType,
            buffer: buf,
          });
          idx++;
        }
      }
    }

    return this.sendSignedRequest(cfg, ctx.event, payload, files);
  }

  async edit(ctx: EditContext): Promise<void> {
    const cfg = this.getConfig(ctx.destination);
    const { renderedText } = renderTemplate(ctx.template, ctx.item, {
      customCaption: ctx.newCaption,
      maxLength: 8000,
    });
    const payload = {
      ...this.buildPayload(ctx, 'content.updated', renderedText),
      target_external_id: ctx.externalMessageId,
    };
    await this.sendSignedRequest(cfg, 'content.updated', payload, []);
  }

  async delete(ctx: DeleteContext): Promise<void> {
    const cfg = this.getConfig(ctx.destination);
    const payload = {
      event: 'content.deleted',
      archive_code: ctx.item.archiveCode,
      platform: ctx.item.platform,
      target_external_id: ctx.externalMessageId,
      acted_by: ctx.actedByUserId ?? null,
      deleted_at: new Date().toISOString(),
    };
    await this.sendSignedRequest(cfg, 'content.deleted', payload, []);
  }

  async healthCheck(destination: DestinationRecord): Promise<PluginHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const cfg = this.getConfig(destination);
      const parsed = assertSafeOutboundUrl(cfg.url, {
        allowPrivate: this.options.allowPrivateUrls,
      });
      return {
        ok: true,
        name: destination.name,
        detail: `Configured (${cfg.mode}) -> ${parsed.origin}`,
        checkedAt,
      };
    } catch (err) {
      return {
        ok: false,
        name: destination.name,
        detail: err instanceof Error ? err.message : String(err),
        checkedAt,
      };
    }
  }
}
