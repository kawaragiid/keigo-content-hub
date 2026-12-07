import {
  AttachmentBuilder,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  type TextBasedChannel,
} from 'discord.js';
import type {
  DeadLetterJobRecord,
  DestinationRecord,
  MediaAssetRecord,
  RoutingRuleRecord,
  ScrapedItemRecord,
  TemplateRecord,
} from '@keigo/contracts';
import type { AppConfig } from '../config.js';
import type { DigestService } from '../core/digest.js';
import type { DispatcherService } from '../core/dispatcher.js';
import type { AdaptiveScheduler } from '../core/scheduler.js';
import type { TrafficController } from '../core/traffic-controller.js';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import type { WaBaileysIngestor } from '../plugins/ingestors/wa-baileys.js';
import type { PythonWorkerClient } from '../plugins/ingestors/worker-bridge.js';
import type { MediaVaultService } from '../vault/media-vault.js';
import { buildDlqCardPayload, buildQueueCardPayload } from './cards.js';
import { buildSlashCommands } from './commands.js';
import { DashboardManager } from './dashboard.js';
import { DiscordInteractionHandler } from './interactions.js';

export class DiscordAdminBot {
  public readonly client: Client;
  public readonly dashboard: DashboardManager;
  private readonly handler: DiscordInteractionHandler;

  constructor(
    private readonly deps: {
      config: AppConfig;
      repo: HubRepository;
      vault: MediaVaultService;
      dispatcher: DispatcherService;
      traffic: TrafficController;
      digest: DigestService;
      scheduler: AdaptiveScheduler;
      worker: PythonWorkerClient;
      waIngestor?: WaBaileysIngestor;
      logger: AppLogger;
    },
  ) {
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
    });

    this.dashboard = new DashboardManager({
      client: this.client,
      config: deps.config,
      repo: deps.repo,
      vault: deps.vault,
      worker: deps.worker,
      waIngestor: deps.waIngestor,
      logger: deps.logger,
    });

    this.handler = new DiscordInteractionHandler({
      ...deps,
      dashboard: this.dashboard,
      postLogMessage: async (text) => {
        await this.postAlertLog('Info Sistem', text);
      },
    });
  }

  async start(): Promise<void> {
    if (!this.deps.config.DISCORD_TOKEN) {
      this.deps.logger.warn('DISCORD_TOKEN belum diisi; Discord Bot dilewati (Local API & Core tetap berjalan).');
      return;
    }

    this.client.on('error', (err) => {
      this.deps.logger.error({ err }, 'Discord client error');
    });

    this.client.once(Events.ClientReady, async () => {
      this.deps.logger.info({ botTag: this.client.user?.tag }, 'Discord Bot connected');
      await this.registerGuildCommands();
      await this.dashboard.refreshPinnedDashboard();
    });

    this.client.on(Events.InteractionCreate, async (interaction) => {
      await this.handler.handle(interaction);
    });

    await this.client.login(this.deps.config.DISCORD_TOKEN);
  }

  async stop(): Promise<void> {
    this.client.destroy();
  }

  private async registerGuildCommands(): Promise<void> {
    const clientId = this.deps.config.DISCORD_CLIENT_ID || this.client.user?.id;
    if (!this.deps.config.DISCORD_GUILD_ID) {
      this.deps.logger.warn(
        'DISCORD_GUILD_ID belum diisi; registrasi guild slash commands dilewati. Isi DISCORD_GUILD_ID di .env agar slash command aktif.',
      );
      return;
    }
    if (!clientId) return;
    try {
      const rest = new REST({ version: '10' }).setToken(this.deps.config.DISCORD_TOKEN);
      await rest.put(
        Routes.applicationGuildCommands(
          clientId,
          this.deps.config.DISCORD_GUILD_ID,
        ),
        { body: buildSlashCommands() },
      );
      this.deps.logger.info({ clientId, guildId: this.deps.config.DISCORD_GUILD_ID }, 'Guild slash commands registered');
    } catch (err) {
      this.deps.logger.error({ err }, 'Failed registering slash commands');
    }
  }

  async postQueueCard(
    item: ScrapedItemRecord,
    assets: MediaAssetRecord[],
    suggestedRules: RoutingRuleRecord[],
  ): Promise<string | null> {
    if (!this.deps.config.ADMIN_QUEUE_CHANNEL_ID || !this.client.isReady()) return null;
    try {
      const ch = (await this.client.channels.fetch(
        this.deps.config.ADMIN_QUEUE_CHANNEL_ID,
      )) as TextBasedChannel | null;
      if (!ch || !ch.isSendable()) return null;

      const payload = await buildQueueCardPayload({
        item,
        assets,
        suggestedRules,
        allDestinations: this.deps.repo.listDestinations(),
        vault: this.deps.vault,
      });
      const sent = await ch.send(payload);
      return sent.id;
    } catch (err) {
      this.deps.logger.error({ err, archiveCode: item.archiveCode }, 'Failed sending card to #admin-queue');
      return null;
    }
  }

  async postDlqCard(
    job: DeadLetterJobRecord,
    item: ScrapedItemRecord | null,
    dest: DestinationRecord | null,
  ): Promise<void> {
    if (!this.deps.config.ADMIN_LOGS_CHANNEL_ID || !this.client.isReady()) return;
    try {
      const ch = (await this.client.channels.fetch(
        this.deps.config.ADMIN_LOGS_CHANNEL_ID,
      )) as TextBasedChannel | null;
      if (!ch || !ch.isSendable()) return;

      const sent = await ch.send(buildDlqCardPayload({ job, item, dest }));
      this.deps.repo.setDeadLetterMessageId(job.id, sent.id);
    } catch (err) {
      this.deps.logger.error({ err, dlqId: job.id }, 'Failed posting DLQ card');
    }
  }

  async postAlertLog(title: string, message: string, attachmentPng?: Buffer): Promise<void> {
    if (!this.deps.config.ADMIN_LOGS_CHANNEL_ID || !this.client.isReady()) return;
    try {
      const ch = (await this.client.channels.fetch(
        this.deps.config.ADMIN_LOGS_CHANNEL_ID,
      )) as TextBasedChannel | null;
      if (!ch || !ch.isSendable()) return;

      const embed = new EmbedBuilder()
        .setColor(0xfee75c)
        .setTitle(title)
        .setDescription(message.slice(0, 4000))
        .setTimestamp(new Date());

      const files = attachmentPng ? [new AttachmentBuilder(attachmentPng, { name: 'wa-qr.png' })] : [];
      await ch.send({ embeds: [embed], files });
    } catch (err) {
      this.deps.logger.warn({ err }, 'Failed sending alert to #admin-logs');
    }
  }

  async handlePostPublishDiscordHook(input: {
    channelId: string;
    messageId: string;
    template: TemplateRecord | null;
    threadTitle: string;
  }): Promise<void> {
    if (!this.client.isReady() || !input.template) return;
    try {
      const ch = await this.client.channels.fetch(input.channelId);
      if (!ch || !('messages' in ch)) return;
      const msg = await ch.messages.fetch(input.messageId);
      if (input.template.autoThread && 'startThread' in msg) {
        await msg.startThread({ name: input.threadTitle }).catch(() => undefined);
      }
      for (const emoji of input.template.autoReactions.slice(0, 5)) {
        await msg.react(emoji).catch(() => undefined);
      }
    } catch (err) {
      this.deps.logger.warn({ err, messageId: input.messageId }, 'Post-publish thread/reaction hook warning');
    }
  }
}
