import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import type {
  DeadLetterJobRecord,
  DestinationRecord,
  MediaAssetRecord,
  RoutingRuleRecord,
  ScrapedItemRecord,
} from '@keigo/contracts';
import type { MediaVaultService } from '../vault/media-vault.js';

export async function buildQueueCardPayload(input: {
  item: ScrapedItemRecord;
  assets: MediaAssetRecord[];
  suggestedRules: RoutingRuleRecord[];
  allDestinations: DestinationRecord[];
  vault: MediaVaultService;
  lockNotice?: string | null;
  completedNotice?: string | null;
}) {
  const { item, assets, suggestedRules, allDestinations, vault } = input;
  const defaultDestIds = [...new Set(suggestedRules.map((r) => r.destinationId))];
  const defaultDestNames = allDestinations
    .filter((d) => defaultDestIds.includes(d.id))
    .map((d) => d.name);

  const badge = item.isCatchup ? '⚠️ CATCH-UP PASCA-OFFLINE' : '📥 ANTREAN MODERASI';
  const captionPreview = item.caption.trim() ? item.caption.slice(0, 1800) : '*(Tanpa caption)*';

  const embed = new EmbedBuilder()
    .setColor(item.isCatchup ? 0xfee75c : 0x5865f2)
    .setTitle(`${badge} • ${item.archiveCode}`)
    .setAuthor({
      name: `${item.platform.toUpperCase()} • ${item.authorName} (${item.contentType})`,
      url: item.sourceUrl ?? undefined,
    })
    .setDescription(captionPreview)
    .addFields(
      {
        name: 'Default Tujuan',
        value: defaultDestNames.length > 0 ? defaultDestNames.join(', ') : '*(Belum ada rule — pilih manual)*',
        inline: true,
      },
      {
        name: 'Media Tersimpan',
        value: `${assets.length} file`,
        inline: true,
      },
    )
    .setTimestamp(new Date(item.publishedAt));

  if (item.sourceUrl) {
    embed.addFields({ name: 'Link Asli', value: item.sourceUrl, inline: false });
  }

  const footerText =
    input.completedNotice ??
    input.lockNotice ??
    `Status: ${item.status} • ID #${item.id}`;
  embed.setFooter({ text: footerText });

  const files: AttachmentBuilder[] = [];
  if (!input.completedNotice && assets.length > 0) {
    const first = assets[0];
    if (!first.isPruned) {
      if (first.mediaType === 'image' && !first.exceedsLimit) {
        const buf = await vault.readAssetBuffer(first);
        if (buf) files.push(new AttachmentBuilder(buf, { name: first.filename }));
      } else {
        const thumb = await vault.readThumbBuffer(first);
        if (thumb) files.push(new AttachmentBuilder(thumb, { name: `preview_${first.sortOrder}.jpg` }));
      }
    }
  }

  const disabled = Boolean(input.completedNotice);

  const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`q:approve:${item.id}`)
      .setLabel('Teruskan')
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`q:edit:${item.id}`)
      .setLabel('Edit & Teruskan')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`q:schedule:${item.id}`)
      .setLabel('Jadwalkan')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`q:reject:${item.id}`)
      .setLabel('Tolak & Arsipkan')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
  );

  const components: Array<ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>> = [btnRow];

  const enabledDests = allDestinations.filter((d) => d.isEnabled).slice(0, 25);

  // Quick Soya / Hinata buttons for instant 1-click routing on WA/unknown posts
  const soyaDest = enabledDests.find((d) => /soya|黒川想矢/i.test(d.name));
  const hinataDest = enabledDests.find((d) => /hinata|柊木陽太/i.test(d.name));
  if (soyaDest || hinataDest) {
    const quickRow = new ActionRowBuilder<ButtonBuilder>();
    if (soyaDest) {
      quickRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`q:quick:${item.id}:${soyaDest.id}`)
          .setLabel('🐳 Kirim Soya')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(disabled),
      );
    }
    if (hinataDest) {
      quickRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`q:quick:${item.id}:${hinataDest.id}`)
          .setLabel('🐣 Kirim Hinata')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(disabled),
      );
    }
    if (soyaDest && hinataDest) {
      quickRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`q:quick:${item.id}:${soyaDest.id}_${hinataDest.id}`)
          .setLabel('🐳🐣 Keduanya')
          .setStyle(ButtonStyle.Success)
          .setDisabled(disabled),
      );
    }
    components.push(quickRow);
  }

  if (enabledDests.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`q:dests:${item.id}`)
      .setPlaceholder('Pilih tujuan lain (kirim langsung ke pilihan ini)...')
      .setMinValues(1)
      .setMaxValues(enabledDests.length)
      .setDisabled(disabled)
      .addOptions(
        enabledDests.map((d) => ({
          label: `${d.name} (${d.type === 'discord_webhook' ? 'Discord' : 'Outbound Web'})`.slice(0, 100),
          value: String(d.id),
          default: defaultDestIds.includes(d.id),
        })),
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }

  return { embeds: [embed], files, components };
}

export function buildDlqCardPayload(input: {
  job: DeadLetterJobRecord;
  item: ScrapedItemRecord | null;
  dest: DestinationRecord | null;
  resolvedNotice?: string | null;
}) {
  const { job, item, dest, resolvedNotice } = input;
  const embed = new EmbedBuilder()
    .setColor(resolvedNotice ? 0x57f287 : 0xed4245)
    .setTitle(resolvedNotice ? `✅ DLQ #${job.id} Diselesaikan` : `❌ Pengiriman Gagal (DLQ #${job.id})`)
    .addFields(
      { name: 'Arsip', value: item ? `${item.archiveCode} (${item.platform})` : '-', inline: true },
      { name: 'Tujuan', value: dest ? `${dest.name} (${dest.type})` : '-', inline: true },
      { name: 'Percobaan', value: `${job.attempts}x`, inline: true },
      { name: 'Penyebab Error', value: `\`\`\`${job.errorMessage.slice(0, 900)}\`\`\``, inline: false },
    )
    .setTimestamp(new Date(job.createdAt));

  if (resolvedNotice) {
    embed.setFooter({ text: resolvedNotice });
  }

  const disabled = Boolean(resolvedNotice);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`dlq:retry:${job.id}`)
      .setLabel('Coba Lagi')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`dlq:ignore:${job.id}`)
      .setLabel('Abaikan')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
  );

  return { embeds: [embed], components: [row] };
}
