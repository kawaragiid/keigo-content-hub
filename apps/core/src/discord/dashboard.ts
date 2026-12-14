import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type Client,
  type TextBasedChannel,
} from 'discord.js';
import type { AppConfig } from '../config.js';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import type { WaBaileysIngestor } from '../plugins/ingestors/wa-baileys.js';
import type { PythonWorkerClient } from '../plugins/ingestors/worker-bridge.js';
import type { MediaVaultService } from '../vault/media-vault.js';

export class DashboardManager {
  constructor(
    private readonly deps: {
      client: Client;
      config: AppConfig;
      repo: HubRepository;
      vault: MediaVaultService;
      worker: PythonWorkerClient;
      waIngestor?: WaBaileysIngestor;
      logger: AppLogger;
    },
  ) {}

  async buildStatusEmbed(): Promise<EmbedBuilder> {
    const counts = this.deps.repo.getDashboardCounts();
    const vaultStats = await this.deps.vault.getVaultStats();
    const workerHealth = await this.deps.worker.health();
    const burners = this.deps.repo.listBurnerAccounts('instagram');
    const activeIg = burners.filter((b) => b.status === 'active').length;
    const cooldownIg = burners.filter((b) => b.status === 'cooldown').length;
    const challengeIg = burners.filter((b) => b.status === 'challenge').length;
    const waStatus = this.deps.waIngestor?.getConnectionStatus() ?? 'disabled';

    const usedGb = (vaultStats.diskBytes / (1024 * 1024 * 1024)).toFixed(2);
    const maxGb = this.deps.vault.getMaxVaultGb();
    const retDays = this.deps.vault.getRetentionDays();
    const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    const pauseFlags = [
      this.deps.repo.isPlatformPaused('all') ? 'ALL' : null,
      this.deps.repo.isPlatformPaused('wa') ? 'WA' : null,
      this.deps.repo.isPlatformPaused('instagram') ? 'IG' : null,
      this.deps.repo.isPlatformPaused('tiktok') ? 'TikTok' : null,
    ].filter(Boolean);

    return new EmbedBuilder()
      .setColor(challengeIg > 0 || counts.unresolvedDlq > 0 ? 0xfee75c : 0x57f287)
      .setTitle('📊 Keigo Content Hub — Live Status Dashboard')
      .addFields(
        { name: 'WA Baileys', value: `\`${waStatus}\``, inline: true },
        {
          name: 'Python Worker',
          value: workerHealth.ok ? `🟢 Online (${workerHealth.detail})` : `🔴 Offline (${workerHealth.detail})`,
          inline: true,
        },
        {
          name: 'Akun Tumbal IG',
          value: `Active: **${activeIg}** | Cooldown: **${cooldownIg}** | Challenge: **${challengeIg}**`,
          inline: true,
        },
        {
          name: 'Target Aktif',
          value: `${counts.targetsEnabled} / ${counts.targetsTotal}`,
          inline: true,
        },
        {
          name: 'Antrean Moderasi / Jadwal',
          value: `${counts.pendingQueue} review / ${counts.scheduledQueue} terjadwal`,
          inline: true,
        },
        {
          name: 'Terkirim (24j) / DLQ',
          value: `${counts.publishedLast24h} terkirim / ${counts.unresolvedDlq} DLQ`,
          inline: true,
        },
        {
          name: 'Media Vault',
          value: `${usedGb} GB / ${maxGb} GB (${vaultStats.assetCount} file, retensi ${retDays} hr)`,
          inline: true,
        },
        {
          name: 'RAM Core / Pause',
          value: `${memMb} MB | Pause: ${pauseFlags.length ? pauseFlags.join(', ') : 'Tidak ada'}`,
          inline: true,
        },
      )
      .setTimestamp(new Date())
      .setFooter({ text: 'Push-Only Mode • Local API 127.0.0.1' });
  }

  async refreshPinnedDashboard(): Promise<void> {
    if (!this.deps.config.ADMIN_CONTROL_CHANNEL_ID) return;
    try {
      const ch = (await this.deps.client.channels.fetch(
        this.deps.config.ADMIN_CONTROL_CHANNEL_ID,
      )) as TextBasedChannel | null;
      if (!ch || !ch.isSendable()) return;

      const embed = await this.buildStatusEmbed();
      const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('hub:open')
          .setLabel('🎛️ Buka Menu Kontrol (/hub)')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId('hub:dash_refresh')
          .setLabel('🔄 Refresh Status')
          .setStyle(ButtonStyle.Secondary),
      );
      const payload = { embeds: [embed], components: [actionRow] };

      const existingId = this.deps.repo.getConfig('dashboard_message_id');
      if (existingId && 'messages' in ch) {
        try {
          const msg = await ch.messages.fetch(existingId);
          await msg.edit(payload);
          return;
        } catch {
          // message deleted, recreate below
        }
      }

      const sent = await ch.send(payload);
      this.deps.repo.setConfig('dashboard_message_id', sent.id);
      if ('pin' in sent && typeof sent.pin === 'function') {
        await sent.pin().catch(() => undefined);
      }
    } catch (err) {
      this.deps.logger.warn({ err }, 'Failed refreshing pinned dashboard');
    }
  }
}
