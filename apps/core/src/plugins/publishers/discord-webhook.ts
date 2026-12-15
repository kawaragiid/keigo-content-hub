import { AttachmentBuilder, EmbedBuilder, WebhookClient } from 'discord.js';
import type {
  DeleteContext,
  DestinationConfigDiscord,
  DestinationRecord,
  EditContext,
  Platform,
  PluginHealth,
  PublishContext,
  PublishResult,
  PublisherPlugin,
  TemplateRecord,
} from '@keigo/contracts';
import type { HubRepository } from '../../db/repositories.js';
import type { MediaVaultService } from '../../vault/media-vault.js';
import { appendJapaneseTranslationIfNeeded } from '../../core/jp-translator.js';
import { buildSafeAllowedMentions, renderTemplate } from '../../core/template-renderer.js';

const PLATFORM_COLORS: Record<Platform, number> = {
  wa: 0x25d366,
  instagram: 0xe1306c,
  tiktok: 0x00f2ea,
  manual: 0x5865f2,
  digest: 0xfee75c,
};

const PLATFORM_LABELS: Record<Platform, string> = {
  wa: 'WhatsApp Channel',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  manual: 'Manual Ingest',
  digest: 'Digest Rekap',
};

export type DiscordPostPublishHook = (input: {
  channelId: string;
  messageId: string;
  template: TemplateRecord | null;
  threadTitle: string;
}) => Promise<void>;

export function composeMinimalDiscordContent(
  renderedText: string,
  mentionRoleId: string | null | undefined,
  sourceUrl: string | null | undefined,
  oversizedNote: string | null,
  maxLen = 2000,
): string {
  const prefixParts: string[] = [];
  const suffixParts: string[] = [];
  if (mentionRoleId) prefixParts.push(`<@&${mentionRoleId}>`);
  if (oversizedNote) suffixParts.push(oversizedNote);
  if (sourceUrl) suffixParts.push(`[↗ Sumber](<${sourceUrl}>)`);

  const cleanBody = renderedText.trim();
  const fixedBlocks = [...prefixParts, ...suffixParts];
  const fixedLen = fixedBlocks.join('\n\n').length;

  if (!cleanBody) {
    return fixedBlocks.join('\n\n').slice(0, maxLen);
  }

  const sepOverhead = (prefixParts.length > 0 ? 2 : 0) + (suffixParts.length > 0 ? 2 : 0);
  const bodyBudget = maxLen - fixedLen - sepOverhead;

  if (bodyBudget <= 0) {
    return fixedBlocks.join('\n\n').slice(0, maxLen);
  }

  const fittedBody =
    cleanBody.length > bodyBudget
      ? `${cleanBody.slice(0, Math.max(0, bodyBudget - 1)).trimEnd()}…`
      : cleanBody;

  return [...prefixParts, fittedBody, ...suffixParts].join('\n\n').slice(0, maxLen);
}

export class DiscordWebhookPublisher implements PublisherPlugin {
  public readonly type = 'discord_webhook' as const;

  constructor(
    private readonly repo: HubRepository,
    private readonly vault: MediaVaultService,
    private readonly postPublishHook?: DiscordPostPublishHook,
  ) {}

  private getConfig(destination: DestinationRecord): DestinationConfigDiscord {
    return this.repo.decryptDestinationConfig<DestinationConfigDiscord>(destination);
  }

  private cleanDisplayName(raw: string | null | undefined, fallback: string): string {
    const val = (raw ?? '').trim();
    if (!val || /^https?:\/\//i.test(val)) return fallback;
    return val;
  }

  private buildEmbed(
    ctx: PublishContext,
    renderedText: string,
    oversizedLinksNote: string | null,
    style: 'embed_clean' | 'embed_full',
  ): EmbedBuilder {
    const { item } = ctx;
    const descParts = [renderedText];
    if (oversizedLinksNote) descParts.push(oversizedLinksNote);
    const description = descParts.filter(Boolean).join('\n\n').slice(0, 4096);

    const embed = new EmbedBuilder()
      .setColor(PLATFORM_COLORS[item.platform] ?? 0x5865f2)
      .setDescription(description || '*(Tanpa caption)*');

    if (style === 'embed_clean') {
      if (item.sourceUrl) {
        embed.setURL(item.sourceUrl);
      }
      return embed;
    }

    const displayName = this.cleanDisplayName(ctx.sourceDisplayName ?? item.authorName, PLATFORM_LABELS[item.platform]);
    embed
      .setAuthor({
        name: `${PLATFORM_LABELS[item.platform]} • ${displayName}`,
        iconURL: ctx.sourceAvatarUrl ?? item.authorAvatarUrl ?? undefined,
        url: item.sourceUrl ?? undefined,
      })
      .setTimestamp(new Date(item.publishedAt))
      .setFooter({
        text: `Archive: ${item.archiveCode} • ${item.contentType}${ctx.deliveryType === 'reshare' ? ' • RESHARE' : ''}`,
      });

    if (item.sourceUrl) {
      embed.setTitle('Buka Postingan Asli');
      embed.setURL(item.sourceUrl);
    }

    return embed;
  }

  private buildMinimalContent(
    renderedText: string,
    mentionRoleId: string | null | undefined,
    sourceUrl: string | null | undefined,
    oversizedNote: string | null,
  ): string {
    return composeMinimalDiscordContent(renderedText, mentionRoleId, sourceUrl, oversizedNote, 2000);
  }

  async publish(ctx: PublishContext): Promise<PublishResult> {
    const cfg = this.getConfig(ctx.destination);
    const style = cfg.displayStyle ?? 'minimal';
    const baseMaxLen = style === 'minimal' ? (cfg.autoTranslateJp ? 900 : 1400) : 3200;
    const { renderedText: baseRenderedText } = renderTemplate(ctx.template, ctx.item, {
      customCaption: ctx.customCaption,
      maxLength: baseMaxLen,
    });
    const renderedText = await appendJapaneseTranslationIfNeeded(
      baseRenderedText,
      Boolean(cfg.autoTranslateJp),
    );

    const maxBytes = Math.floor(this.vault.getDiscordMaxUploadMb() * 1024 * 1024);
    const files: AttachmentBuilder[] = [];
    let hasOversized = false;

    for (const asset of ctx.assets) {
      if (asset.isPruned) continue;
      if (asset.exceedsLimit || asset.sizeBytes > maxBytes) {
        hasOversized = true;
        const thumbBuf = await this.vault.readThumbBuffer(asset);
        if (thumbBuf) {
          files.push(new AttachmentBuilder(thumbBuf, { name: `${asset.sortOrder}_thumb.jpg` }));
        }
        continue;
      }
      const buf = await this.vault.readAssetBuffer(asset);
      if (buf) {
        files.push(new AttachmentBuilder(buf, { name: asset.filename }));
      }
    }

    const oversizedNote = hasOversized
      ? `⚠️ *Media melebihi batas ${this.vault.getDiscordMaxUploadMb()} MB — buka link sumber untuk kualitas penuh.*`
      : null;

    const allowedMentions = buildSafeAllowedMentions(ctx.mentionRoleId);
    const identityOverride = cfg.preserveWebhookProfile
      ? {}
      : {
          username: this.cleanDisplayName(
            ctx.sourceDisplayName ?? ctx.item.authorName,
            ctx.destination.name,
          ).slice(0, 80),
          avatarURL: ctx.sourceAvatarUrl ?? ctx.item.authorAvatarUrl ?? undefined,
        };

    const client = new WebhookClient({ url: cfg.webhookUrl });
    try {
      const firstBatch = files.slice(0, 10);
      const sendPayload =
        style === 'minimal'
          ? {
              ...identityOverride,
              content:
                this.buildMinimalContent(renderedText, ctx.mentionRoleId, ctx.item.sourceUrl, oversizedNote) ||
                (firstBatch.length > 0 ? undefined : '*(Tanpa caption)*'),
              files: firstBatch,
              allowedMentions,
            }
          : {
              ...identityOverride,
              content: ctx.mentionRoleId ? `<@&${ctx.mentionRoleId}>` : undefined,
              embeds: [this.buildEmbed(ctx, renderedText, oversizedNote, style)],
              files: firstBatch,
              allowedMentions,
            };

      const sent = await client.send(sendPayload);

      // Send any remaining media (>10 attachments) sequentially
      for (let i = 10; i < files.length; i += 10) {
        const chunk = files.slice(i, i + 10);
        await client.send({
          ...identityOverride,
          files: chunk,
          allowedMentions: buildSafeAllowedMentions(null),
        });
      }

      if (this.postPublishHook && ctx.template && (ctx.template.autoThread || ctx.template.autoReactions.length > 0)) {
        await this.postPublishHook({
          channelId: cfg.channelId,
          messageId: sent.id,
          template: ctx.template,
          threadTitle: `${this.cleanDisplayName(ctx.item.authorName, ctx.destination.name)}`.slice(0, 95),
        });
      }

      return {
        externalMessageId: sent.id,
        deliveredAt: new Date().toISOString(),
        metadata: { channelId: cfg.channelId },
      };
    } finally {
      client.destroy();
    }
  }

  async edit(ctx: EditContext): Promise<void> {
    const cfg = this.getConfig(ctx.destination);
    const style = cfg.displayStyle ?? 'minimal';
    const { renderedText } = renderTemplate(ctx.template, ctx.item, {
      customCaption: ctx.newCaption,
      maxLength: style === 'minimal' ? 1850 : 3800,
    });
    const client = new WebhookClient({ url: cfg.webhookUrl });
    try {
      if (style === 'minimal') {
        await client.editMessage(ctx.externalMessageId, {
          content: this.buildMinimalContent(renderedText, ctx.mentionRoleId, ctx.item.sourceUrl, null),
          embeds: [],
          allowedMentions: buildSafeAllowedMentions(ctx.mentionRoleId),
        });
      } else {
        const embed = this.buildEmbed(ctx, renderedText, null, style);
        await client.editMessage(ctx.externalMessageId, {
          content: ctx.mentionRoleId ? `<@&${ctx.mentionRoleId}>` : undefined,
          embeds: [embed],
          allowedMentions: buildSafeAllowedMentions(ctx.mentionRoleId),
        });
      }
    } finally {
      client.destroy();
    }
  }

  async delete(ctx: DeleteContext): Promise<void> {
    const cfg = this.getConfig(ctx.destination);
    const client = new WebhookClient({ url: cfg.webhookUrl });
    try {
      await client.deleteMessage(ctx.externalMessageId);
    } finally {
      client.destroy();
    }
  }

  async healthCheck(destination: DestinationRecord): Promise<PluginHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const cfg = this.getConfig(destination);
      const res = await fetch(cfg.webhookUrl, { method: 'GET' });
      return {
        ok: res.ok,
        name: destination.name,
        detail: res.ok ? 'Webhook aktif' : `HTTP ${res.status}`,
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
