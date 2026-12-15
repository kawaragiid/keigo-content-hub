import {
  ActionRowBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
} from 'discord.js';
import type { ContentType, Platform } from '@keigo/contracts';
import type { AppConfig } from '../config.js';
import type { DigestService } from '../core/digest.js';
import type { DispatcherService } from '../core/dispatcher.js';
import type { AdaptiveScheduler } from '../core/scheduler.js';
import type { TrafficController } from '../core/traffic-controller.js';
import type { HubRepository } from '../db/repositories.js';
import type { AppLogger } from '../logger.js';
import type { WaBaileysIngestor } from '../plugins/ingestors/wa-baileys.js';
import { mapWorkerPayloadToNormalized, type PythonWorkerClient } from '../plugins/ingestors/worker-bridge.js';
import { assertSafeOutboundUrl } from '../security/url-guard.js';
import type { MediaVaultService } from '../vault/media-vault.js';
import { buildDlqCardPayload, buildQueueCardPayload } from './cards.js';
import { CommunityOnboardingController } from './community-onboarding.js';
import type { DashboardManager } from './dashboard.js';
import { GameArcadeController } from './game-arcade.js';
import { HubMenuController } from './hub-menu.js';
import { authorizeAdminAction } from './rbac.js';

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}

export function parseScheduleInput(raw: string): Date | null {
  const s = raw.trim();
  const relMatch = s.match(/^\+(\d+)\s*(m|h|d)$/i);
  if (relMatch) {
    const val = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const mult = unit === 'm' ? 60_000 : unit === 'h' ? 3600_000 : 86400_000;
    return new Date(Date.now() + val * mult);
  }
  const hmMatch = s.match(/^(\d{1,2}):(\d{2})$/);
  if (hmMatch) {
    const h = Number(hmMatch[1]);
    const m = Number(hmMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      const target = new Date();
      target.setHours(h, m, 0, 0);
      if (target.getTime() <= Date.now()) {
        target.setDate(target.getDate() + 1);
      }
      return target;
    }
  }
  const parsed = new Date(s.replace(' ', 'T'));
  if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now()) {
    return parsed;
  }
  return null;
}

export interface DiscordInteractionDeps {
  config: AppConfig;
  repo: HubRepository;
  vault: MediaVaultService;
  dispatcher: DispatcherService;
  traffic: TrafficController;
  digest: DigestService;
  scheduler: AdaptiveScheduler;
  worker: PythonWorkerClient;
  waIngestor?: WaBaileysIngestor;
  dashboard: DashboardManager;
  logger: AppLogger;
  postLogMessage: (text: string) => Promise<void>;
}

const SUPER_ADMIN_COMMANDS = new Set(['target', 'dest', 'template', 'route', 'account']);

export class DiscordInteractionHandler {
  private readonly hubMenu: HubMenuController;
  private readonly gameArcade: GameArcadeController;
  private readonly onboarding: CommunityOnboardingController;

  constructor(private readonly deps: DiscordInteractionDeps) {
    this.hubMenu = new HubMenuController(deps);
    this.gameArcade = new GameArcadeController({ config: deps.config, repo: deps.repo });
    this.onboarding = new CommunityOnboardingController(deps.logger);
  }

  async handle(interaction: Interaction): Promise<void> {
    try {
      if (interaction.isChatInputCommand()) {
        await this.handleSlashCommand(interaction);
      } else if (interaction.isButton()) {
        if (await this.onboarding.handleButton(interaction)) return;
        if (await this.gameArcade.handleButton(interaction)) return;
        if (await this.hubMenu.handleButton(interaction)) return;
        await this.handleButton(interaction);
      } else if (interaction.isStringSelectMenu()) {
        if (await this.hubMenu.handleStringSelect(interaction)) return;
        await this.handleSelectMenu(interaction);
      } else if (interaction.isChannelSelectMenu()) {
        await this.hubMenu.handleChannelSelect(interaction);
      } else if (interaction.isRoleSelectMenu()) {
        await this.hubMenu.handleRoleSelect(interaction);
      } else if (interaction.isModalSubmit()) {
        if (await this.hubMenu.handleModal(interaction)) return;
        await this.handleModal(interaction);
      }
    } catch (err) {
      this.deps.logger.error({ err }, 'Discord interaction failed');
      const msg = `Terjadi error: ${err instanceof Error ? err.message : String(err)}`;
      if (interaction.isRepliable()) {
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => undefined);
        } else {
          await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => undefined);
        }
      }
    }
  }

  private async handleSlashCommand(i: ChatInputCommandInteraction): Promise<void> {
    if (i.commandName === 'game') {
      return this.gameArcade.handleSlashGame(i);
    }

    const sub = i.options.getSubcommand(false);
    const requiresSuper =
      SUPER_ADMIN_COMMANDS.has(i.commandName) ||
      (i.commandName === 'system' && sub !== 'status');

    const auth = authorizeAdminAction(
      { channelId: i.channelId, member: i.member },
      this.deps.config,
      requiresSuper ? 'super_admin' : 'moderator',
    );
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return;
    }

    switch (i.commandName) {
      case 'hub':
        return this.hubMenu.handleSlashHub(i);
      case 'target':
        return this.cmdTarget(i, sub!);
      case 'dest':
        return this.cmdDest(i, sub!);
      case 'template':
        return this.cmdTemplate(i, sub!);
      case 'route':
        return this.cmdRoute(i, sub!);
      case 'ingest':
        return this.cmdIngest(i);
      case 'queue':
        return this.cmdQueue(i, sub!);
      case 'post':
        return this.cmdPost(i, sub!);
      case 'archive':
        return this.cmdArchive(i, sub!);
      case 'digest':
        return this.cmdDigest(i, sub!);
      case 'account':
        return this.cmdAccount(i, sub!);
      case 'system':
        return this.cmdSystem(i, sub!);
    }
  }

  private async cmdTarget(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'add') {
      const platform = i.options.getString('platform', true) as 'wa' | 'instagram' | 'tiktok';
      const identifier = i.options.getString('identifier', true).replace(/^@/, '');
      const mode = (i.options.getString('mode') ?? 'moderation') as 'auto' | 'moderation';
      const seedMode = (i.options.getString('seed_mode') ?? 'cursor_only') as 'cursor_only' | 'archive_last_n';
      const intervalMin = i.options.getInteger('interval_min') ?? (platform === 'wa' ? 20 : 25);
      const batchStories = i.options.getBoolean('batch_stories') ?? true;
      const displayName = i.options.getString('display_name') ?? identifier;

      const defaultTypes: Record<'wa' | 'instagram' | 'tiktok', ContentType[]> = {
        wa: ['wa_message'],
        instagram: ['ig_feed', 'ig_carousel', 'ig_reel', 'ig_story'],
        tiktok: ['tiktok_video', 'tiktok_slideshow'],
      };

      try {
        const target = this.deps.repo.createTarget({
          platform,
          identifier,
          displayName,
          mode,
          seedMode,
          batchStories,
          contentTypes: defaultTypes[platform],
          pollIntervalMin: intervalMin,
        });
        this.deps.repo.addAuditLog(i.user.id, 'target.add', { targetId: target.id, platform, identifier });
        await i.reply({
          content: `✅ Target **#${target.id}** (\`${platform}\` / \`${identifier}\`) ditambahkan.\nMode: \`${mode}\`, Seed: \`${seedMode}\`, Interval: \`${intervalMin} mnt\`.`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          await i.reply({
            content: `❌ Target \`${platform}\` / \`${identifier}\` sudah terdaftar.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        throw err;
      }
      return;
    }

    if (sub === 'list') {
      const targets = this.deps.repo.listTargets();
      if (targets.length === 0) {
        await i.reply({ content: 'Belum ada target terdaftar.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = targets.map(
        (t) =>
          `• **#${t.id}** [${t.platform.toUpperCase()}] \`${t.identifier}\` — mode: \`${t.mode}\` | ${t.pollIntervalMin}m | ${t.isEnabled ? '🟢 aktif' : '⏸️ nonaktif'} | seeded=${t.isSeeded}`,
      );
      await i.reply({ content: lines.join('\n').slice(0, 1950), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'edit') {
      const id = i.options.getInteger('id', true);
      const updated = this.deps.repo.updateTarget(id, {
        mode: (i.options.getString('mode') as 'auto' | 'moderation' | null) ?? undefined,
        pollIntervalMin: i.options.getInteger('interval_min') ?? undefined,
        isEnabled: i.options.getBoolean('enabled') ?? undefined,
        batchStories: i.options.getBoolean('batch_stories') ?? undefined,
      });
      if (!updated) {
        await i.reply({ content: `Target #${id} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      this.deps.repo.addAuditLog(i.user.id, 'target.edit', { id });
      await i.reply({ content: `✅ Target **#${id}** diperbarui.`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'remove') {
      const id = i.options.getInteger('id', true);
      const ok = this.deps.repo.deleteTarget(id);
      if (ok) this.deps.repo.addAuditLog(i.user.id, 'target.remove', { id });
      await i.reply({
        content: ok ? `🗑️ Target #${id} dihapus (arsip lama aman).` : `Target #${id} tidak ditemukan.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'check-now') {
      const id = i.options.getInteger('id', true);
      const target = this.deps.repo.getTargetById(id);
      if (!target) {
        await i.reply({ content: `Target #${id} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.scheduler.pollTargetNow(target);
      await i.editReply({ content: `${res.ok ? '✅' : '⚠️'} Hasil cek **#${id}**: ${res.message}` });
    }
  }

  private async cmdDest(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'add-discord') {
      const ch = i.options.getChannel('channel', true) as TextChannel;
      const name = i.options.getString('name', true);
      const templateName = i.options.getString('template');
      if (ch.type !== ChannelType.GuildText && ch.type !== ChannelType.GuildAnnouncement) {
        await i.reply({ content: 'Pilih text channel atau announcement channel.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (this.deps.repo.getDestinationByName(name)) {
        await i.reply({ content: `❌ Tujuan bernama \`${name}\` sudah ada.`, flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const webhook = await ch.createWebhook({ name: `KeigoHub • ${name}`.slice(0, 80) });
      const tpl = templateName ? this.deps.repo.getTemplateByName(templateName) : null;
      const dest = this.deps.repo.createDestination({
        type: 'discord_webhook',
        name,
        templateId: tpl?.id ?? null,
        config: {
          channelId: ch.id,
          channelName: ch.name,
          webhookId: webhook.id,
          webhookToken: webhook.token ?? '',
          webhookUrl: webhook.url,
        },
      });
      this.deps.repo.addAuditLog(i.user.id, 'dest.add_discord', { destId: dest.id, channelId: ch.id });
      await i.editReply({ content: `✅ Tujuan Discord **#${dest.id}** (\`${dest.name}\` -> <#${ch.id}>) dibuat.` });
      return;
    }

    if (sub === 'add-webhook') {
      const name = i.options.getString('name', true);
      const url = i.options.getString('url', true);
      const secret = i.options.getString('secret', true);
      const mode = (i.options.getString('mode') ?? 'multipart') as 'multipart' | 'json';
      const templateName = i.options.getString('template');
      const tpl = templateName ? this.deps.repo.getTemplateByName(templateName) : null;

      try {
        assertSafeOutboundUrl(url, { allowPrivate: this.deps.config.ALLOW_PRIVATE_WEBHOOKS });
      } catch (err) {
        await i.reply({
          content: `❌ URL Webhook ditolak: ${err instanceof Error ? err.message : String(err)}`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      try {
        const dest = this.deps.repo.createDestination({
          type: 'outbound_webhook',
          name,
          templateId: tpl?.id ?? null,
          config: { url, secret, mode },
        });
        this.deps.repo.addAuditLog(i.user.id, 'dest.add_webhook', { destId: dest.id, mode });
        await i.reply({
          content: `✅ Outbound Push Webhook **#${dest.id}** (\`${dest.name}\`, mode: \`${mode}\`) terdaftar.`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          await i.reply({ content: `❌ Tujuan bernama \`${name}\` sudah ada.`, flags: MessageFlags.Ephemeral });
          return;
        }
        throw err;
      }
      return;
    }

    if (sub === 'list') {
      const dests = this.deps.repo.listDestinations();
      if (dests.length === 0) {
        await i.reply({ content: 'Belum ada tujuan terdaftar.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = dests.map(
        (d) => `• **#${d.id}** \`${d.name}\` (${d.type}) — ${d.isEnabled ? '🟢 aktif' : '⏸️ nonaktif'}`,
      );
      await i.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'test') {
      const id = i.options.getInteger('id', true);
      const dest = this.deps.repo.getDestinationById(id);
      if (!dest) {
        await i.reply({ content: `Tujuan #${id} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      const pub = this.deps.dispatcher.getPublisher(dest.type);
      if (!pub) {
        await i.reply({ content: 'Publisher plugin tidak tersedia.', flags: MessageFlags.Ephemeral });
        return;
      }
      const health = await pub.healthCheck(dest);
      await i.reply({
        content: `${health.ok ? '🟢' : '🔴'} Test **${dest.name}**: ${health.detail}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'remove') {
      const id = i.options.getInteger('id', true);
      const ok = this.deps.repo.deleteDestination(id);
      await i.reply({
        content: ok ? `🗑️ Tujuan #${id} dihapus.` : `Tujuan #${id} tidak ditemukan.`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  private async cmdTemplate(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'set') {
      const name = i.options.getString('name', true);
      const header = i.options.getString('header') ?? '';
      const bodyFormat = i.options.getString('body') ?? '{{caption}}';
      const footer = i.options.getString('footer') ?? '';
      const autoThread = i.options.getBoolean('auto_thread') ?? false;
      const reactionsRaw = i.options.getString('reactions') ?? '';
      const autoReactions = reactionsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const tpl = this.deps.repo.upsertTemplate({
        name,
        header,
        bodyFormat,
        footer,
        autoThread,
        autoReactions,
      });
      await i.reply({
        content: `✅ Template **${tpl.name}** (#${tpl.id}) disimpan. Auto-thread: \`${tpl.autoThread}\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'list') {
      const tpls = this.deps.repo.listTemplates();
      if (tpls.length === 0) {
        await i.reply({ content: 'Belum ada template kustom.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = tpls.map(
        (t) => `• **#${t.id}** \`${t.name}\` | thread=${t.autoThread} | reactions=${t.autoReactions.join(' ')}`,
      );
      await i.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
    }
  }

  private async cmdRoute(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'add') {
      const targetId = i.options.getInteger('target_id', true);
      const destinationId = i.options.getInteger('destination_id', true);
      const contentTypeFilter = (i.options.getString('content_type') ?? '*') as ContentType | '*';
      const modeOverride = i.options.getString('mode_override') as 'auto' | 'moderation' | null;
      const includeRaw = i.options.getString('include_keywords') ?? '';
      const excludeRaw = i.options.getString('exclude_keywords') ?? '';
      const mentionRole = i.options.getRole('mention_role');

      const rule = this.deps.repo.createRoutingRule({
        targetId,
        destinationId,
        contentTypeFilter,
        modeOverride,
        includeKeywords: includeRaw.split(',').map((s) => s.trim()).filter(Boolean),
        excludeKeywords: excludeRaw.split(',').map((s) => s.trim()).filter(Boolean),
        mentionRoleId: mentionRole?.id ?? null,
      });
      this.deps.repo.addAuditLog(i.user.id, 'route.add', { ruleId: rule.id, targetId, destinationId });
      await i.reply({
        content: `✅ Rule **#${rule.id}** dibuat: Target #${targetId} (${contentTypeFilter}) -> Dest #${destinationId}.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'list') {
      const rules = this.deps.repo.listRoutingRules();
      if (rules.length === 0) {
        await i.reply({ content: 'Belum ada aturan routing.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = rules.map(
        (r) =>
          `• **#${r.id}** Target #${r.targetId} (${r.contentTypeFilter}) -> Dest #${r.destinationId} | mode=${r.modeOverride ?? 'inherit'} | +kw=${r.includeKeywords.length} -kw=${r.excludeKeywords.length}`,
      );
      await i.reply({ content: lines.join('\n').slice(0, 1950), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'remove') {
      const id = i.options.getInteger('id', true);
      const ok = this.deps.repo.deleteRoutingRule(id);
      await i.reply({
        content: ok ? `🗑️ Rule #${id} dihapus.` : `Rule #${id} tidak ditemukan.`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  private async cmdIngest(i: ChatInputCommandInteraction): Promise<void> {
    const url = i.options.getString('url', true);
    await i.deferReply({ flags: MessageFlags.Ephemeral });

    let igSession: string | null = null;
    if (url.includes('instagram.com')) {
      const burner = this.deps.repo.selectNextActiveBurner('instagram');
      if (burner) igSession = this.deps.repo.decryptBurnerSession(burner);
    }

    const res = await this.deps.worker.ingestUrl(url, igSession);
    if (res.status !== 'ok' || !res.item) {
      await i.editReply({ content: `❌ Gagal ingest URL: ${res.error_message ?? 'Unknown error'}` });
      return;
    }

    const normalized = mapWorkerPayloadToNormalized(res.item, null);
    const ingested = await this.deps.traffic.ingestItem(normalized, { forceModeration: true });
    this.deps.repo.addAuditLog(i.user.id, 'manual.ingest', { url, archiveCode: ingested.item.archiveCode });
    await i.editReply({
      content: ingested.duplicate
        ? `ℹ️ Konten sudah ada di arsip (${ingested.item.archiveCode}).`
        : `✅ Berhasil masuk Media Vault & #admin-queue dengan kode **${ingested.item.archiveCode}**!`,
    });
  }

  private async cmdQueue(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'list') {
      const items = this.deps.repo.listPendingQueue(15);
      if (items.length === 0) {
        await i.reply({ content: 'Antrean moderasi kosong.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = items.map(
        (it) => `• \`${it.archiveCode}\` [${it.platform}] **${it.authorName}**: ${it.caption.slice(0, 70)}`,
      );
      await i.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'approve') {
      const code = i.options.getString('archive_code', true);
      const destId = i.options.getInteger('destination_id', true);
      const role = i.options.getRole('mention_role');
      const item = this.deps.repo.getItemByArchiveCode(code);
      if (!item) {
        await i.reply({ content: `Arsip ${code} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      if (item.status === 'published') {
        await i.reply({
          content: `ℹ️ ${item.archiveCode} sudah berstatus \`published\`. Gunakan \`/archive reshare\` untuk kirim ulang.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
      if (!lock.acquired) {
        await i.reply({ content: `🔒 Item sedang dikunci oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
        return;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const res = await this.deps.dispatcher.dispatchToMany(item.id, [
          {
            destinationId: destId,
            deliveryType: 'approved',
            mentionRoleId: role?.id ?? null,
            actedByUserId: i.user.id,
          },
        ]);
        await i.editReply({
          content:
            res.succeeded > 0
              ? `✅ ${item.archiveCode} diteruskan ke Dest #${destId}.`
              : `⏳ Pengiriman gagal pada percobaan awal (dijadwalkan retry / cek \`#admin-logs\`).`,
        });
      } finally {
        this.deps.repo.releaseItemLock(item.id, i.user.id, true);
      }
      return;
    }

    if (sub === 'reject') {
      const code = i.options.getString('archive_code', true);
      const item = this.deps.repo.getItemByArchiveCode(code);
      if (!item) {
        await i.reply({ content: `Arsip ${code} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
      if (!lock.acquired) {
        await i.reply({ content: `🔒 Item sedang dikunci oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
        return;
      }
      this.deps.repo.updateItemStatus(item.id, 'rejected');
      this.deps.repo.releaseItemLock(item.id, i.user.id, true);
      this.deps.repo.addAuditLog(i.user.id, 'queue.reject', { archiveCode: item.archiveCode });
      await i.reply({ content: `🗑️ ${item.archiveCode} ditolak & disimpan ke arsip.`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'unlock') {
      const code = i.options.getString('archive_code', true);
      const item = this.deps.repo.getItemByArchiveCode(code);
      if (!item) {
        await i.reply({ content: `Arsip ${code} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      if (!item.lockOwnerId) {
        await i.reply({ content: `ℹ️ ${item.archiveCode} tidak sedang terkunci.`, flags: MessageFlags.Ephemeral });
        return;
      }
      const superCheck = authorizeAdminAction(
        { channelId: i.channelId, member: i.member },
        this.deps.config,
        'super_admin',
      );
      const isOwner = item.lockOwnerId === i.user.id;
      if (!isOwner && !superCheck.ok) {
        await i.reply({
          content: `❌ Item dikunci oleh <@${item.lockOwnerId}>. Hanya pemilik lock atau Super Admin yang dapat membuka paksa.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      this.deps.repo.releaseItemLock(item.id, i.user.id, true);
      this.deps.repo.addAuditLog(i.user.id, 'queue.unlock', { archiveCode: item.archiveCode });
      await i.reply({ content: `🔓 Lock pada **${item.archiveCode}** berhasil dilepaskan.`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'schedule-list') {
      const items = this.deps.repo.listScheduledQueue(15);
      if (items.length === 0) {
        await i.reply({ content: 'Tidak ada kiriman terjadwal.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = items.map((it) => `• \`${it.archiveCode}\` dijadwalkan pada \`${it.scheduledFor}\``);
      await i.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'schedule-cancel') {
      const code = i.options.getString('archive_code', true);
      const item = this.deps.repo.getItemByArchiveCode(code);
      if (!item || item.status !== 'scheduled') {
        await i.reply({ content: `Item terjadwal ${code} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      this.deps.repo.updateItemStatus(item.id, 'archived');
      await i.reply({ content: `✅ Jadwal ${item.archiveCode} dibatalkan & dikembalikan ke arsip.`, flags: MessageFlags.Ephemeral });
    }
  }

  private async cmdPost(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    const code = i.options.getString('archive_code', true);
    const item = this.deps.repo.getItemByArchiveCode(code);
    if (!item) {
      await i.reply({ content: `Arsip ${code} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
      return;
    }
    const activeDeliveries = this.deps.repo
      .listDeliveriesForItem(item.id)
      .filter((d) => (d.status === 'sent' || d.status === 'edited') && d.externalMessageId);
    if (activeDeliveries.length === 0) {
      await i.reply({
        content: `ℹ️ **${item.archiveCode}** belum memiliki kiriman aktif yang bisa diedit/ditarik.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await i.deferReply({ flags: MessageFlags.Ephemeral });

    if (sub === 'edit') {
      const caption = i.options.getString('caption', true);
      const res = await this.deps.dispatcher.editPublishedPost(code, caption, i.user.id);
      await i.editReply({
        content: `✅ Post **${code}** diperbarui di **${res.updatedCount}** tujuan.${res.errors.length ? `\nError: ${res.errors.join('; ')}` : ''}`,
      });
      return;
    }

    if (sub === 'recall') {
      const res = await this.deps.dispatcher.recallPublishedPost(code, i.user.id);
      await i.editReply({
        content: `🗑️ Post **${code}** ditarik/dihapus dari **${res.recalledCount}** tujuan.${res.errors.length ? `\nError: ${res.errors.join('; ')}` : ''}`,
      });
    }
  }

  private async cmdArchive(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'search') {
      const query = i.options.getString('query') ?? undefined;
      const platform = (i.options.getString('platform') as Platform | null) ?? undefined;
      const days = i.options.getInteger('days') ?? 21;
      const items = this.deps.repo.searchArchivedItems({ query, platform, days, limit: 15 });
      if (items.length === 0) {
        await i.reply({ content: 'Tidak ditemukan item di arsip.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = items.map(
        (it) => `• \`${it.archiveCode}\` [${it.platform}/${it.status}] **${it.authorName}**: ${it.caption.slice(0, 65)}`,
      );
      await i.reply({ content: lines.join('\n').slice(0, 1950), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'view') {
      const code = i.options.getString('archive_code', true);
      const item = this.deps.repo.getItemByArchiveCode(code);
      if (!item) {
        await i.reply({ content: `Arsip ${code} tidak ditemukan.`, flags: MessageFlags.Ephemeral });
        return;
      }
      const assets = this.deps.repo.listMediaAssetsByItem(item.id);
      const mediaInfo = assets
        .map((a) => `${a.filename} (${Math.round(a.sizeBytes / 1024)} KB, ${a.isPruned ? 'pruned' : 'ready'})`)
        .join(', ');
      await i.reply({
        content: `**${item.archiveCode}** [${item.platform}/${item.contentType}] status=\`${item.status}\`\nAuthor: ${item.authorName}\nMedia: ${mediaInfo || 'tidak ada'}\nCaption:\n${item.caption.slice(0, 1200)}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'reshare') {
      const code = i.options.getString('archive_code', true);
      const destId = i.options.getInteger('destination_id', true);
      const caption = i.options.getString('caption');
      const role = i.options.getRole('mention_role');

      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.dispatcher.reshareItem(code, [destId], {
        actorId: i.user.id,
        customCaption: caption,
        mentionRoleId: role?.id ?? null,
      });
      await i.editReply({
        content: res.ok && res.succeeded > 0
          ? `✅ Reshare **${code}** ke Dest #${destId} berhasil.`
          : `❌ Reshare gagal: ${res.error ?? 'cek DLQ di #admin-logs'}`,
      });
    }
  }

  private async cmdDigest(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'create') {
      const title = i.options.getString('title', true);
      const codes = i.options.getString('codes', true).split(',');
      const destId = i.options.getInteger('destination_id', true);
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      const res = await this.deps.digest.createManualDigest({
        title,
        archiveCodes: codes,
        destinationIds: [destId],
        actorId: i.user.id,
      });
      await i.editReply({
        content: res.ok
          ? `✅ Digest **${res.digestResult?.item.archiveCode}** diterbitkan!${res.missingCodes.length ? ` (Tidak ditemukan: ${res.missingCodes.join(', ')})` : ''}`
          : `❌ ${res.error}`,
      });
      return;
    }

    if (sub === 'schedule') {
      const name = i.options.getString('name', true);
      const intervalMinutes = i.options.getInteger('interval_minutes', true);
      const destId = i.options.getInteger('destination_id', true);
      try {
        const sched = this.deps.repo.createDigestSchedule({
          name,
          intervalMinutes,
          destinationIds: [destId],
        });
        await i.reply({
          content: `✅ Jadwal Digest **#${sched.id}** (\`${sched.name}\`) tiap ${intervalMinutes} menit aktif.`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          await i.reply({ content: `❌ Jadwal Digest bernama \`${name}\` sudah ada.`, flags: MessageFlags.Ephemeral });
          return;
        }
        throw err;
      }
    }
  }

  private async cmdAccount(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'ig-add') {
      const modal = new ModalBuilder()
        .setCustomId('modal:ig_add')
        .setTitle('Tambah / Update Sesi Akun Tumbal IG');

      const labelInput = new TextInputBuilder()
        .setCustomId('label')
        .setLabel('Label Akun Tumbal (unik, cth: ig_tumbal_1)')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

      const sessionInput = new TextInputBuilder()
        .setCustomId('session_json')
        .setLabel('JSON Session instagrapi (terenkripsi)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true);

      const proxyInput = new TextInputBuilder()
        .setCustomId('proxy_url')
        .setLabel('Proxy URL (opsional, kosongkan jika lokal)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false);

      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(labelInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(sessionInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(proxyInput),
      );
      await i.showModal(modal);
      return;
    }

    if (sub === 'ig-status') {
      const accounts = this.deps.repo.listBurnerAccounts('instagram');
      if (accounts.length === 0) {
        await i.reply({ content: 'Belum ada akun tumbal IG. Gunakan `/account ig-add`.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = accounts.map(
        (b) =>
          `• **#${b.id}** \`${b.label}\` — status: **${b.status}** | req/jam: ${b.hourlyReqCount}${b.cooldownUntil ? ` | cooldown s/d ${b.cooldownUntil}` : ''}${b.lastError ? ` | err: ${b.lastError.slice(0, 50)}` : ''}`,
      );
      await i.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'ig-toggle') {
      const id = i.options.getInteger('id', true);
      const status = i.options.getString('status', true) as 'active' | 'disabled';
      const acc = this.deps.repo.updateBurnerStatus(id, status, { cooldownUntil: null, lastError: null });
      await i.reply({
        content: acc ? `✅ Akun tumbal #${id} (\`${acc.label}\`) diset menjadi \`${status}\`.` : `Akun #${id} tidak ditemukan.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'wa-pair') {
      if (!this.deps.waIngestor) {
        await i.reply({ content: 'WA Baileys sedang nonaktif (`WA_ENABLED=false`).', flags: MessageFlags.Ephemeral });
        return;
      }
      const phone = i.options.getString('phone', true);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const code = await this.deps.waIngestor.requestPairingCode(phone);
      this.deps.repo.addAuditLog(i.user.id, 'account.wa_pair', { phoneSuffix: phone.slice(-4) });
      await i.editReply({
        content: `🔐 **Pairing Code WhatsApp Anda:** \`${code}\`\nBuka WA di HP -> *Perangkat Tertaut* -> *Tautkan dengan nomor telepon* -> masukkan kode di atas.`,
      });
    }
  }

  private async cmdSystem(i: ChatInputCommandInteraction, sub: string): Promise<void> {
    if (sub === 'status') {
      const embed = await this.deps.dashboard.buildStatusEmbed();
      await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'pause' || sub === 'resume') {
      const scope = i.options.getString('scope', true) as 'all' | 'wa' | 'instagram' | 'tiktok';
      const paused = sub === 'pause';
      this.deps.repo.setPlatformPaused(scope, paused);
      this.deps.repo.addAuditLog(i.user.id, `system.${sub}`, { scope });
      await this.deps.dashboard.refreshPinnedDashboard();
      await i.reply({
        content: `${paused ? '⏸️' : '▶️'} Scraping **${scope}** ${paused ? 'dijeda' : 'dilanjutkan'}.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'config') {
      const retDays = i.options.getInteger('retention_days');
      const maxVaultGb = i.options.getNumber('max_vault_gb');
      const maxUploadMb = i.options.getNumber('discord_max_upload_mb');
      if (retDays !== null) this.deps.repo.setConfig('retention_days', String(retDays));
      if (maxVaultGb !== null) this.deps.repo.setConfig('max_vault_gb', String(maxVaultGb));
      if (maxUploadMb !== null) this.deps.repo.setConfig('discord_max_upload_mb', String(maxUploadMb));
      this.deps.repo.addAuditLog(i.user.id, 'system.config', { retDays, maxVaultGb, maxUploadMb });
      await i.reply({
        content: `⚙️ Config Vault diperbarui: Retensi=${this.deps.vault.getRetentionDays()}hr, MaxVault=${this.deps.vault.getMaxVaultGb()}GB, MaxUpload=${this.deps.vault.getDiscordMaxUploadMb()}MB.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'dlq-retry') {
      const jobId = i.options.getInteger('job_id', true);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.dispatcher.retryDeadLetterJob(jobId, i.user.id);
      await i.editReply({
        content: res.ok ? `✅ DLQ #${jobId} berhasil dikirim ulang.` : `❌ Retry DLQ #${jobId} gagal: ${res.error}`,
      });
    }
  }

  private async handleButton(i: ButtonInteraction): Promise<void> {
    const auth = authorizeAdminAction({ channelId: i.channelId, member: i.member }, this.deps.config, 'moderator');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return;
    }

    const [prefix, action, idStr, extraArg] = i.customId.split(':');
    const id = Number(idStr);

    if (prefix === 'dlq') {
      if (action === 'retry') {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const res = await this.deps.dispatcher.retryDeadLetterJob(id, i.user.id);
        if (res.ok) {
          const job = this.deps.repo.getDeadLetterJobById(id);
          if (job) {
            const item = job.itemId ? this.deps.repo.getItemById(job.itemId) : null;
            const dest = job.destinationId ? this.deps.repo.getDestinationById(job.destinationId) : null;
            await i.message.edit(
              buildDlqCardPayload({ job, item, dest, resolvedNotice: `Diulang sukses oleh @${i.user.username}` }),
            );
          }
          await i.editReply({ content: `✅ DLQ #${id} berhasil dikirim ulang.` });
        } else {
          await i.editReply({ content: `❌ Masih gagal: ${res.error}` });
        }
        return;
      }

      if (action === 'ignore') {
        this.deps.dispatcher.ignoreDeadLetterJob(id, i.user.id);
        const job = this.deps.repo.getDeadLetterJobById(id);
        if (job) {
          const item = job.itemId ? this.deps.repo.getItemById(job.itemId) : null;
          const dest = job.destinationId ? this.deps.repo.getDestinationById(job.destinationId) : null;
          await i.update(
            buildDlqCardPayload({ job, item, dest, resolvedNotice: `Diabaikan oleh @${i.user.username}` }),
          );
        }
        return;
      }
    }

    if (prefix === 'q') {
      const item = this.deps.repo.getItemById(id);
      if (!item) {
        await i.reply({ content: 'Item antrean tidak ditemukan.', flags: MessageFlags.Ephemeral });
        return;
      }

      if (action === 'quick' && extraArg) {
        if (item.status === 'published') {
          await i.reply({
            content: `ℹ️ ${item.archiveCode} sudah berstatus \`published\`.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
        if (!lock.acquired) {
          await i.reply({ content: `🔒 Kartu sedang ditinjau oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
          return;
        }
        const destIds = extraArg
          .split('_')
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0);
        if (destIds.length === 0) {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
          await i.reply({ content: 'Tujuan cepat tidak valid.', flags: MessageFlags.Ephemeral });
          return;
        }
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const allRules = item.targetId ? this.deps.repo.listRoutingRules(item.targetId) : [];
        let res: { succeeded: number; failed: number };
        try {
          res = await this.deps.dispatcher.dispatchToMany(
            item.id,
            destIds.map((destinationId) => {
              const matchedRule = allRules.find((r) => r.destinationId === destinationId);
              return {
                destinationId,
                deliveryType: 'approved',
                mentionRoleId: matchedRule?.mentionRoleId ?? null,
                actedByUserId: i.user.id,
              };
            }),
          );
        } finally {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
        }
        const destNames = destIds
          .map((did) => this.deps.repo.getDestinationById(did)?.name ?? `#${did}`)
          .join(', ');
        const card = await buildQueueCardPayload({
          item: this.deps.repo.getItemById(item.id)!,
          assets: this.deps.repo.listMediaAssetsByItem(item.id),
          suggestedRules: [],
          allDestinations: this.deps.repo.listDestinations(),
          vault: this.deps.vault,
          completedNotice: `✅ Dikirim cepat ke ${destNames} oleh @${i.user.username}`,
        });
        await i.message.edit({ embeds: card.embeds, components: card.components });
        await i.editReply({ content: `✅ ${item.archiveCode} dikirim ke **${destNames}** (${res.succeeded} sukses).` });
        return;
      }

      if (action === 'approve') {
        if (item.status === 'published') {
          await i.reply({
            content: `ℹ️ ${item.archiveCode} sudah berstatus \`published\`. Gunakan \`/archive reshare\` jika ingin kirim ulang.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
        if (!lock.acquired) {
          await i.reply({ content: `🔒 Kartu sedang ditinjau oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
          return;
        }
        const rawRules = item.targetId ? this.deps.repo.listRoutingRules(item.targetId) : [];
        const enabledDestIds = new Set(this.deps.repo.listDestinations(true).map((d) => d.id));
        const matchingByDest = new Map<number, (typeof rawRules)[number]>();
        for (const r of rawRules) {
          if (
            r.isEnabled &&
            enabledDestIds.has(r.destinationId) &&
            (r.contentTypeFilter === '*' || r.contentTypeFilter === item.contentType) &&
            !matchingByDest.has(r.destinationId)
          ) {
            matchingByDest.set(r.destinationId, r);
          }
        }
        const rules = [...matchingByDest.values()];
        if (rules.length === 0) {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
          await i.reply({
            content: 'Item ini belum punya aturan tujuan yang cocok. Gunakan dropdown **Pilih tujuan** di kartu ini.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        await i.deferReply({ flags: MessageFlags.Ephemeral });
        let res: { succeeded: number; failed: number };
        try {
          res = await this.deps.dispatcher.dispatchToMany(
            item.id,
            rules.map((r) => ({
              destinationId: r.destinationId,
              deliveryType: 'approved',
              mentionRoleId: r.mentionRoleId,
              actedByUserId: i.user.id,
            })),
          );
        } finally {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
        }
        const card = await buildQueueCardPayload({
          item: this.deps.repo.getItemById(item.id)!,
          assets: this.deps.repo.listMediaAssetsByItem(item.id),
          suggestedRules: rules,
          allDestinations: this.deps.repo.listDestinations(),
          vault: this.deps.vault,
          completedNotice: `✅ Diteruskan ke ${res.succeeded} tujuan oleh @${i.user.username}`,
        });
        await i.message.edit({ embeds: card.embeds, components: card.components });
        await i.editReply({ content: `✅ ${item.archiveCode} diteruskan (${res.succeeded} sukses, ${res.failed} gagal).` });
        return;
      }

      if (action === 'reject') {
        const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
        if (!lock.acquired) {
          await i.reply({ content: `🔒 Kartu sedang ditinjau oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
          return;
        }
        this.deps.repo.updateItemStatus(item.id, 'rejected');
        this.deps.repo.releaseItemLock(item.id, i.user.id, true);
        this.deps.repo.addAuditLog(i.user.id, 'queue.reject', { archiveCode: item.archiveCode });
        const card = await buildQueueCardPayload({
          item: this.deps.repo.getItemById(item.id)!,
          assets: this.deps.repo.listMediaAssetsByItem(item.id),
          suggestedRules: [],
          allDestinations: this.deps.repo.listDestinations(),
          vault: this.deps.vault,
          completedNotice: `🗑️ Ditolak & diarsipkan oleh @${i.user.username}`,
        });
        await i.update({ embeds: card.embeds, components: card.components });
        return;
      }

      if (action === 'edit') {
        const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
        if (!lock.acquired) {
          await i.reply({ content: `🔒 Kartu sedang dikunci oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
          return;
        }
        const modal = new ModalBuilder()
          .setCustomId(`modal:edit:${item.id}`)
          .setTitle(`Edit & Teruskan ${item.archiveCode}`);
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('caption')
              .setLabel('Caption Pengumuman')
              .setStyle(TextInputStyle.Paragraph)
              .setValue(item.caption.slice(0, 3900))
              .setRequired(false),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('dest_ids')
              .setLabel('Destination IDs pisah koma (kosong=default)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('mention_role_id')
              .setLabel('Role ID untuk mention (opsional)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
        );
        await i.showModal(modal);
        return;
      }

      if (action === 'schedule') {
        const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
        if (!lock.acquired) {
          await i.reply({ content: `🔒 Kartu sedang dikunci oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
          return;
        }
        const modal = new ModalBuilder()
          .setCustomId(`modal:schedule:${item.id}`)
          .setTitle(`Jadwalkan ${item.archiveCode}`);
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('when')
              .setLabel('Waktu (+30m, +2h, 08:00, YYYY-MM-DD HH:MM)')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('dest_ids')
              .setLabel('Destination IDs pisah koma (kosong=default)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
        );
        await i.showModal(modal);
      }
    }
  }

  private async handleSelectMenu(i: StringSelectMenuInteraction): Promise<void> {
    const auth = authorizeAdminAction({ channelId: i.channelId, member: i.member }, this.deps.config, 'moderator');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return;
    }

    const [prefix, action, idStr] = i.customId.split(':');
    if (prefix === 'q' && action === 'dests') {
      const itemId = Number(idStr);
      const item = this.deps.repo.getItemById(itemId);
      if (!item) {
        await i.reply({ content: 'Item tidak ditemukan.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lock = this.deps.repo.acquireItemLock(item.id, i.user.id);
      if (!lock.acquired) {
        await i.reply({ content: `🔒 Kartu sedang dikunci oleh <@${lock.lockedBy}>.`, flags: MessageFlags.Ephemeral });
        return;
      }

      const destIds = i.values.map(Number);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.dispatcher.dispatchToMany(
        item.id,
        destIds.map((destinationId) => ({
          destinationId,
          deliveryType: 'approved',
          actedByUserId: i.user.id,
        })),
      );
      this.deps.repo.releaseItemLock(item.id, i.user.id, true);

      const card = await buildQueueCardPayload({
        item: this.deps.repo.getItemById(item.id)!,
        assets: this.deps.repo.listMediaAssetsByItem(item.id),
        suggestedRules: [],
        allDestinations: this.deps.repo.listDestinations(),
        vault: this.deps.vault,
        completedNotice: `✅ Diteruskan ke ${res.succeeded} tujuan pilihan oleh @${i.user.username}`,
      });
      await i.message.edit({ embeds: card.embeds, components: card.components });
      await i.editReply({ content: `✅ ${item.archiveCode} dikirim ke ${res.succeeded} tujuan pilihan.` });
    }
  }

  private async handleModal(i: ModalSubmitInteraction): Promise<void> {
    if (i.customId === 'modal:ig_add') {
      const auth = authorizeAdminAction({ channelId: i.channelId, member: i.member }, this.deps.config, 'super_admin');
      if (!auth.ok) {
        await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
        return;
      }
      const label = i.fields.getTextInputValue('label').trim();
      const sessionJson = i.fields.getTextInputValue('session_json').trim();
      const proxyUrl = i.fields.getTextInputValue('proxy_url').trim() || null;

      if (!label || label.length > 64) {
        await i.reply({ content: '❌ Label harus diisi (maks 64 karakter).', flags: MessageFlags.Ephemeral });
        return;
      }
      if (sessionJson.length > 32_768) {
        await i.reply({ content: '❌ Session JSON terlalu besar (maks 32 KB).', flags: MessageFlags.Ephemeral });
        return;
      }
      let parsedSession: unknown;
      try {
        parsedSession = JSON.parse(sessionJson);
      } catch {
        await i.reply({ content: '❌ Format JSON session tidak valid.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (!parsedSession || typeof parsedSession !== 'object' || Array.isArray(parsedSession)) {
        await i.reply({ content: '❌ Session JSON harus berupa objek JSON instagrapi.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (proxyUrl) {
        try {
          new URL(proxyUrl);
        } catch {
          await i.reply({ content: '❌ Format Proxy URL tidak valid.', flags: MessageFlags.Ephemeral });
          return;
        }
      }

      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const acc = this.deps.repo.upsertBurnerAccount({
        platform: 'instagram',
        label,
        sessionPlaintext: sessionJson,
        proxyUrl,
      });
      this.deps.repo.addAuditLog(i.user.id, 'account.ig_add', { burnerId: acc.id, label: acc.label });

      let verifyNote = 'Verifikasi worker dilewati (worker offline).';
      try {
        const verify = await this.deps.worker.verifyInstagramSession(sessionJson, proxyUrl);
        if (verify.valid) {
          verifyNote = `Verifikasi sukses (@${verify.username ?? 'ok'}).`;
        } else {
          verifyNote = `⚠️ Sesi disimpan, namun verifikasi worker melaporkan status \`${verify.status}\`: ${verify.error_message ?? '-'}`;
        }
      } catch {
        // worker may be offline during initial setup
      }

      await i.editReply({
        content: `✅ Akun tumbal IG **#${acc.id}** (\`${acc.label}\`) tersimpan & terenkripsi AES-256-GCM.\n${verifyNote}`,
      });
      return;
    }

    const [prefix, action, idStr] = i.customId.split(':');
    if (prefix === 'modal') {
      const itemId = Number(idStr);
      const item = this.deps.repo.getItemById(itemId);
      if (!item) {
        await i.reply({ content: 'Item tidak ditemukan.', flags: MessageFlags.Ephemeral });
        return;
      }

      if (action === 'edit') {
        const caption = i.fields.getTextInputValue('caption');
        const destRaw = i.fields.getTextInputValue('dest_ids');
        const mentionRoleId = i.fields.getTextInputValue('mention_role_id').trim() || null;

        let destIds = destRaw
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0);
        if (destIds.length === 0 && item.targetId) {
          destIds = [...new Set(this.deps.repo.listRoutingRules(item.targetId).map((r) => r.destinationId))];
        }
        if (destIds.length === 0) {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
          await i.reply({ content: 'Masukkan minimal 1 Destination ID.', flags: MessageFlags.Ephemeral });
          return;
        }

        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const res = await this.deps.dispatcher.dispatchToMany(
          item.id,
          destIds.map((destinationId) => ({
            destinationId,
            deliveryType: 'approved',
            customCaption: caption,
            mentionRoleId,
            actedByUserId: i.user.id,
          })),
        );
        this.deps.repo.releaseItemLock(item.id, i.user.id, true);
        if (item.queueMessageId && i.channel && 'messages' in i.channel) {
          const msg = await i.channel.messages.fetch(item.queueMessageId).catch(() => null);
          if (msg) {
            const card = await buildQueueCardPayload({
              item: this.deps.repo.getItemById(item.id)!,
              assets: this.deps.repo.listMediaAssetsByItem(item.id),
              suggestedRules: [],
              allDestinations: this.deps.repo.listDestinations(),
              vault: this.deps.vault,
              completedNotice: `✏️ Diedit & diteruskan ke ${res.succeeded} tujuan oleh @${i.user.username}`,
            });
            await msg.edit({ embeds: card.embeds, components: card.components }).catch(() => undefined);
          }
        }
        await i.editReply({ content: `✅ ${item.archiveCode} diedit & diteruskan (${res.succeeded} sukses).` });
        return;
      }

      if (action === 'schedule') {
        const whenRaw = i.fields.getTextInputValue('when');
        const destRaw = i.fields.getTextInputValue('dest_ids');
        const when = parseScheduleInput(whenRaw);
        if (!when) {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
          await i.reply({ content: '❌ Format waktu tidak valid atau sudah lewat.', flags: MessageFlags.Ephemeral });
          return;
        }

        let destIds = destRaw
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0);
        if (destIds.length === 0 && item.targetId) {
          destIds = [...new Set(this.deps.repo.listRoutingRules(item.targetId).map((r) => r.destinationId))];
        }
        if (destIds.length === 0) {
          this.deps.repo.releaseItemLock(item.id, i.user.id, true);
          await i.reply({ content: 'Tidak ada tujuan default. Isi Destination IDs.', flags: MessageFlags.Ephemeral });
          return;
        }

        this.deps.repo.scheduleItem(item.id, {
          scheduledFor: when.toISOString(),
          destinationIds: destIds,
        });
        this.deps.repo.addAuditLog(i.user.id, 'queue.schedule', {
          archiveCode: item.archiveCode,
          scheduledFor: when.toISOString(),
        });
        await i.reply({
          content: `⏰ **${item.archiveCode}** dijadwalkan terbit pada \`${when.toISOString()}\`.`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  }
}
