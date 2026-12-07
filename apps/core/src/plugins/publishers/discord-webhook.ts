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

  private buildEmbed(ctx: PublishContext, renderedText: string, oversizedLinksNote: string | null): EmbedBuilder {
    const { item } = ctx;
    const descParts = [renderedText];
    if (oversizedLinksNote) descParts.push(oversizedLinksNote);
    const description = descParts.filter(Boolean).join('\n\n').slice(0, 4096);

    const embed = new EmbedBuilder()
      .setColor(PLATFORM_COLORS[item.platform] ?? 0x5865f2)
      .setAuthor({
        name: `${PLATFORM_LABELS[item.platform]} • ${ctx.sourceDisplayName ?? item.authorName}`,
        iconURL: ctx.sourceAvatarUrl ?? item.authorAvatarUrl ?? undefined,
        url: item.sourceUrl ?? undefined,
      })
      .setDescription(description || '*(Tanpa caption)*')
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

  async publish(ctx: PublishContext): Promise<PublishResult> {
    const cfg = this.getConfig(ctx.destination);
    const { renderedText } = renderTemplate(ctx.template, ctx.item, {
      customCaption: ctx.customCaption,
      maxLength: 3800,
    });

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
      ? `⚠️ *Media video melebihi batas upload Discord (${this.vault.getDiscordMaxUploadMb()} MB). Gunakan link postingan asli untuk memutar penuh.*`
      : null;

    const embed = this.buildEmbed(ctx, renderedText, oversizedNote);
    const allowedMentions = buildSafeAllowedMentions(ctx.mentionRoleId);
    const contentText = ctx.mentionRoleId ? `<@&${ctx.mentionRoleId}>` : undefined;

    const client = new WebhookClient({ url: cfg.webhookUrl });
    try {
      const firstBatch = files.slice(0, 10);
      const sent = await client.send({
        username: (ctx.sourceDisplayName ?? ctx.item.authorName).slice(0, 80),
        avatarURL: ctx.sourceAvatarUrl ?? ctx.item.authorAvatarUrl ?? undefined,
        content: contentText,
        embeds: [embed],
        files: firstBatch,
        allowedMentions,
      });

      // Send any remaining media (>10 attachments) sequentially
      for (let i = 10; i < files.length; i += 10) {
        const chunk = files.slice(i, i + 10);
        await client.send({
          username: (ctx.sourceDisplayName ?? ctx.item.authorName).slice(0, 80),
          avatarURL: ctx.sourceAvatarUrl ?? ctx.item.authorAvatarUrl ?? undefined,
          files: chunk,
          allowedMentions: buildSafeAllowedMentions(null),
        });
      }

      if (this.postPublishHook && ctx.template && (ctx.template.autoThread || ctx.template.autoReactions.length > 0)) {
        await this.postPublishHook({
          channelId: cfg.channelId,
          messageId: sent.id,
          template: ctx.template,
          threadTitle: `${ctx.item.archiveCode} — ${ctx.item.authorName}`.slice(0, 95),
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
    const { renderedText } = renderTemplate(ctx.template, ctx.item, {
      customCaption: ctx.newCaption,
      maxLength: 3800,
    });
    const embed = this.buildEmbed(ctx, renderedText, null);
    const client = new WebhookClient({ url: cfg.webhookUrl });
    try {
      await client.editMessage(ctx.externalMessageId, {
        content: ctx.mentionRoleId ? `<@&${ctx.mentionRoleId}>` : undefined,
        embeds: [embed],
        allowedMentions: buildSafeAllowedMentions(ctx.mentionRoleId),
      });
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
