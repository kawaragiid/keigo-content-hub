import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type RoleSelectMenuInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
} from 'discord.js';
import type { ContentType, DestinationConfigDiscord, DiscordDisplayStyle } from '@keigo/contracts';
import { mapWorkerPayloadToNormalized } from '../plugins/ingestors/worker-bridge.js';
import { assertSafeOutboundUrl } from '../security/url-guard.js';
import type { DiscordInteractionDeps } from './interactions.js';
import { authorizeAdminAction } from './rbac.js';

export type HubReplyPayload = {
  embeds: EmbedBuilder[];
  components: Array<ActionRowBuilder<any>>;
};

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}

const DEFAULT_CONTENT_TYPES: Record<'wa' | 'instagram' | 'tiktok', ContentType[]> = {
  wa: ['wa_message'],
  instagram: ['ig_feed', 'ig_carousel', 'ig_reel', 'ig_story'],
  tiktok: ['tiktok_video', 'tiktok_slideshow'],
};

const SUPER_ADMIN_SECTIONS = new Set(['targets', 'dests', 'routes', 'accounts', 'system']);

export class HubMenuController {
  constructor(private readonly deps: DiscordInteractionDeps) {}

  private requireLevel(
    i: { channelId: string | null; member: any },
    level: 'moderator' | 'super_admin',
  ): { ok: true } | { ok: false; reason: string } {
    const res = authorizeAdminAction({ channelId: i.channelId, member: i.member }, this.deps.config, level);
    return res.ok ? { ok: true } : { ok: false, reason: res.reason };
  }

  buildHomePayload(notice?: string): HubReplyPayload {
    const counts = this.deps.repo.getDashboardCounts();
    const destCount = this.deps.repo.listDestinations().length;
    const routeCount = this.deps.repo.listRoutingRules().length;
    const igCount = this.deps.repo.listBurnerAccounts('instagram').length;
    const waStatus = this.deps.waIngestor?.getConnectionStatus() ?? 'disabled';

    const step1 = destCount > 0 ? '✅' : '⬜';
    const step2 = counts.targetsTotal > 0 ? '✅' : '⬜';
    const step3 = routeCount > 0 ? '✅' : '⬜';
    const step4 = waStatus === 'open' || igCount > 0 ? '✅' : '⬜';

    let nextHint = 'Semua jalur dasar siap! Klik kategori mana saja untuk kelola atau uji coba.';
    if (destCount === 0) {
      nextHint = '👉 **Langkah berikutnya:** Klik **1️⃣ Tujuan & Template** lalu pilih `#🧪・test-output` dulu untuk uji coba!';
    } else if (counts.targetsTotal === 0) {
      nextHint = '👉 **Langkah berikutnya:** Klik **2️⃣ Sumber Konten** untuk menambah WA Channel / TikTok / Instagram.';
    } else if (routeCount === 0) {
      nextHint = '👉 **Langkah berikutnya:** Klik **3️⃣ Sambungkan Jalur** supaya konten dari sumber dikirim ke channel tujuan!';
    }

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('🎛️ Keigo Content Hub — Panel Kontrol 1-Klik')
      .setDescription(
        [
          notice ? `> ${notice}\n` : '',
          'Ikuti urutan **1 → 2 → 3** untuk setup cepat tanpa hafal perintah atau ID:',
          '',
          `${step1} **1️⃣ Channel Tujuan & Template:** ${destCount} tujuan terdaftar`,
          `${step2} **2️⃣ Sumber Konten (Target):** ${counts.targetsEnabled}/${counts.targetsTotal} aktif`,
          `${step3} **3️⃣ Jalur Routing (Target → Channel):** ${routeCount} jalur tersambung`,
          `${step4} **4️⃣ Akun Login:** WA \`${waStatus}\` | IG \`${igCount} akun\``,
          `📦 **Antrean / Jadwal / DLQ:** ${counts.pendingQueue} review | ${counts.scheduledQueue} terjadwal | ${counts.unresolvedDlq} DLQ`,
          '',
          nextHint,
        ]
          .filter((v) => v !== '')
          .join('\n'),
      )
      .setFooter({ text: 'Ketik /hub kapan saja • Menu ephemeral berlaku 15 menit (klik /hub lagi jika kadaluarsa)' });

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('hub:sec:dests').setLabel('1️⃣ Tujuan & Template').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('hub:sec:targets').setLabel('2️⃣ Sumber Konten').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('hub:sec:routes').setLabel('3️⃣ Sambungkan Jalur').setStyle(ButtonStyle.Primary),
    );

    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('hub:sec:accounts').setLabel('4️⃣ Akun (WA & IG)').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('hub:sec:content').setLabel('📦 Antrean, Arsip & Digest').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('hub:sec:system').setLabel('⚙️ Sistem & DLQ').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row1, row2] };
  }

  private buildTargetsPayload(notice?: string): HubReplyPayload {
    const targets = this.deps.repo.listTargets();
    const listText =
      targets.length === 0
        ? '*Belum ada sumber konten. Klik **➕ Tambah Sumber** di bawah untuk mulai.*'
        : targets
            .slice(0, 20)
            .map(
              (t) =>
                `• **#${t.id}** [${t.platform.toUpperCase()}] \`${t.displayName.slice(0, 45)}\` — ${t.isEnabled ? '🟢' : '⏸️'} \`${t.mode}\` • ${t.pollIntervalMin}m • seeded=\`${t.isSeeded}\``,
            )
            .join('\n');

    const embed = new EmbedBuilder()
      .setColor(0x00b0f4)
      .setTitle('2️⃣ Sumber Konten (Target)')
      .setDescription(`${notice ? `> ${notice}\n\n` : ''}${listText}`.slice(0, 4000));

    const components: Array<ActionRowBuilder<any>> = [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:tgt:add_pick').setLabel('➕ Tambah Sumber').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('hub:tgt:ingest_modal').setLabel('📥 Tarik 1 Link (Ingest)').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('hub:home').setLabel('⬅️ Menu Utama').setStyle(ButtonStyle.Secondary),
      ),
    ];

    if (targets.length > 0) {
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('hub:tgt:select')
            .setPlaceholder('Pilih target untuk Cek Sekarang / Ubah Mode / Hapus...')
            .addOptions(
              targets.slice(0, 25).map((t) => ({
                label: `#${t.id} [${t.platform.toUpperCase()}] ${t.displayName}`.slice(0, 100),
                description: `${t.identifier.slice(0, 50)} • ${t.mode} • ${t.isEnabled ? 'aktif' : 'nonaktif'}`.slice(0, 100),
                value: String(t.id),
              })),
            ),
        ),
      );
    }

    return { embeds: [embed], components };
  }

  private buildTargetDetailPayload(targetId: number, notice?: string): HubReplyPayload {
    const t = this.deps.repo.getTargetById(targetId);
    if (!t) return this.buildTargetsPayload('ℹ️ Target sudah tidak ada atau telah dihapus.');

    const embed = new EmbedBuilder()
      .setColor(t.isEnabled ? 0x57f287 : 0x99aab5)
      .setTitle(`🎯 Detail Target #${t.id} — ${t.displayName.slice(0, 80)}`)
      .setDescription(
        [
          notice ? `> ${notice}\n` : '',
          `• **Platform:** \`${t.platform.toUpperCase()}\``,
          `• **Identifier:** \`${t.identifier}\``,
          `• **Status:** ${t.isEnabled ? '🟢 Aktif' : '⏸️ Nonaktif'} | **Seeded:** \`${t.isSeeded}\``,
          `• **Mode Alur:** \`${t.mode}\` (${t.mode === 'auto' ? 'Langsung kirim ke tujuan' : 'Masuk #admin-queue untuk review'})`,
          `• **Interval Cek:** \`${t.pollIntervalMin} menit\``,
        ]
          .filter((v) => v !== '')
          .join('\n'),
      );

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`hub:tgt:check:${t.id}`).setLabel('🔍 Cek Sekarang').setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`hub:tgt:mode:${t.id}`)
        .setLabel(t.mode === 'auto' ? '🔄 Ubah ke Moderasi' : '🔄 Ubah ke Auto')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`hub:tgt:toggle:${t.id}`)
        .setLabel(t.isEnabled ? '⏸️ Nonaktifkan' : '▶️ Aktifkan')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`hub:tgt:del:${t.id}`).setLabel('🗑️ Hapus').setStyle(ButtonStyle.Danger),
    );

    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('hub:sec:targets').setLabel('⬅️ Daftar Sumber').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('hub:sec:routes').setLabel('3️⃣ Lanjut ke Routing').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('hub:home').setLabel('🏠 Menu Utama').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row1, row2] };
  }

  private buildDestsPayload(notice?: string): HubReplyPayload {
    const dests = this.deps.repo.listDestinations();
    const templates = this.deps.repo.listTemplates();
    const tplMap = new Map(templates.map((t) => [t.id, t.name]));

    const destText =
      dests.length === 0
        ? '*Belum ada channel tujuan. Pilih channel Discord di dropdown bawah (mis. `#🧪・test-output` untuk uji coba) atau tambah Outbound Webhook!*'
        : dests
            .slice(0, 20)
            .map((d) => `• **#${d.id}** \`${d.name}\` (${d.type}) • template: \`${d.templateId ? tplMap.get(d.templateId) ?? `#${d.templateId}` : 'default'}\``)
            .join('\n');

    const tplText =
      templates.length === 0
        ? '*(Belum ada template custom)*'
        : templates
            .slice(0, 10)
            .map((t) => `\`${t.name}\``)
            .join(', ');

    const embed = new EmbedBuilder()
      .setColor(0xfee75c)
      .setTitle('1️⃣ Channel Tujuan & Template Pesan')
      .setDescription(
        `${notice ? `> ${notice}\n\n` : ''}**Channel Tujuan Terdaftar:**\n${destText}\n\n**Template Tersedia:** ${tplText}`.slice(
          0,
          4000,
        ),
      );

    const components: Array<ActionRowBuilder<any>> = [
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId('hub:dst:add_ch')
          .setPlaceholder('➕ Tambah Channel Discord Tujuan (tinggal pilih di sini!)')
          .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
      ),
    ];

    if (dests.length > 0) {
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('hub:dst:select')
            .setPlaceholder('Pilih tujuan untuk Tes / Pasang Template / Hapus...')
            .addOptions(
              dests.slice(0, 25).map((d) => ({
                label: `#${d.id} ${d.name}`.slice(0, 100),
                description: d.type,
                value: String(d.id),
              })),
            ),
        ),
      );
    }

    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:dst:pick_existing').setLabel('🔗 Pakai Webhook Lama').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('hub:dst:webhook_modal').setLabel('🌐 Outbound Webhook').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('hub:tpl:modal').setLabel('🎨 Buat/Edit Template').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('hub:home').setLabel('⬅️ Menu Utama').setStyle(ButtonStyle.Secondary),
      ),
    );

    return { embeds: [embed], components };
  }

  private buildDestDetailPayload(destId: number, notice?: string): HubReplyPayload {
    const d = this.deps.repo.getDestinationById(destId);
    if (!d) return this.buildDestsPayload('ℹ️ Tujuan tidak ditemukan atau sudah dihapus.');
    const templates = this.deps.repo.listTemplates();
    const tplName = d.templateId ? templates.find((t) => t.id === d.templateId)?.name ?? `#${d.templateId}` : 'default';

    let discordInfo = '';
    let isDiscord = false;
    if (d.type === 'discord_webhook') {
      isDiscord = true;
      const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(d);
      const styleLabel =
        (cfg.displayStyle ?? 'minimal') === 'minimal'
          ? 'Minimalis (caption + media bersih)'
          : cfg.displayStyle === 'embed_clean'
            ? 'Embed Bersih'
            : 'Embed Lengkap (+ kode arsip)';
      const profLabel = cfg.preserveWebhookProfile ? 'Identitas Webhook Asli' : 'Otomatis Nama Sumber';
      const transLabel = cfg.autoTranslateJp ? 'ON (Jepang → 🇮🇩/🇬🇧)' : 'OFF';
      discordInfo = `\n• **Channel:** <#${cfg.channelId}>\n• **Gaya Tampilan:** \`${styleLabel}\`\n• **Profil Pengirim:** \`${profLabel}\`\n• **Auto-Translate JP:** \`${transLabel}\``;
    }

    const embed = new EmbedBuilder()
      .setColor(0xfee75c)
      .setTitle(`📢 Detail Tujuan #${d.id} — ${d.name}`)
      .setDescription(
        `${notice ? `> ${notice}\n\n` : ''}• **Tipe:** \`${d.type}\`\n• **Template aktif:** \`${tplName}\`${discordInfo}`,
      );

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`hub:dst:test:${d.id}`).setLabel('✅ Tes Koneksi').setStyle(ButtonStyle.Success),
      ...(isDiscord
        ? [
            new ButtonBuilder().setCustomId(`hub:dst:style:${d.id}`).setLabel('🎨 Gaya').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`hub:dst:profile:${d.id}`).setLabel('👤 Profil').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`hub:dst:translate:${d.id}`).setLabel('🌐 Translate JP').setStyle(ButtonStyle.Secondary),
          ]
        : []),
      new ButtonBuilder().setCustomId(`hub:dst:del:${d.id}`).setLabel('🗑️ Hapus').setStyle(ButtonStyle.Danger),
    );

    const components: Array<ActionRowBuilder<any>> = [
      row1,
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:sec:dests').setLabel('⬅️ Kembali ke Daftar Tujuan').setStyle(ButtonStyle.Secondary),
      ),
    ];

    if (templates.length > 0) {
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`hub:dst:set_tpl:${d.id}`)
            .setPlaceholder('🎨 Pasang / ganti template untuk tujuan ini...')
            .addOptions([
              { label: 'Default (tanpa template)', value: 'none' },
              ...templates.slice(0, 24).map((t) => ({
                label: `Template: ${t.name}`.slice(0, 100),
                value: String(t.id),
              })),
            ]),
        ),
      );
    }

    return { embeds: [embed], components };
  }

  private buildRoutesPayload(notice?: string): HubReplyPayload {
    const rules = this.deps.repo.listRoutingRules();
    const targetMap = new Map(this.deps.repo.listTargets().map((t) => [t.id, t]));
    const destMap = new Map(this.deps.repo.listDestinations().map((d) => [d.id, d]));

    const text =
      rules.length === 0
        ? '*Belum ada jalur routing. Klik **➕ Sambungkan Target → Channel** di bawah!*'
        : rules
            .slice(0, 20)
            .map((r) => {
              const tName = targetMap.get(r.targetId)?.displayName ?? `Target #${r.targetId}`;
              const dName = destMap.get(r.destinationId)?.name ?? `Dest #${r.destinationId}`;
              return `• **#${r.id}** \`${tName.slice(0, 35)}\` → \`${dName}\` (\`${r.contentTypeFilter}\` | mode: \`${r.modeOverride ?? 'ikut target'}\`)`;
            })
            .join('\n');

    const embed = new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle('3️⃣ Jalur Routing (Target → Channel Tujuan)')
      .setDescription(`${notice ? `> ${notice}\n\n` : ''}${text}`.slice(0, 4000));

    const components: Array<ActionRowBuilder<any>> = [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('hub:rt:pick_tgt')
          .setLabel('➕ Sambungkan Target → Channel')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('hub:home').setLabel('⬅️ Menu Utama').setStyle(ButtonStyle.Secondary),
      ),
    ];

    if (rules.length > 0) {
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('hub:rt:del_select')
            .setPlaceholder('🗑️ Pilih jalur routing yang ingin dihapus...')
            .addOptions(
              rules.slice(0, 25).map((r) => {
                const tName = targetMap.get(r.targetId)?.displayName ?? `Target #${r.targetId}`;
                const dName = destMap.get(r.destinationId)?.name ?? `Dest #${r.destinationId}`;
                return {
                  label: `Hapus #${r.id}: ${tName} -> ${dName}`.slice(0, 100),
                  description: `Filter: ${r.contentTypeFilter} | mode: ${r.modeOverride ?? 'inherit'}`,
                  value: String(r.id),
                };
              }),
            ),
        ),
      );
    }

    return { embeds: [embed], components };
  }

  private buildAccountsPayload(notice?: string): HubReplyPayload {
    const waStatus = this.deps.waIngestor?.getConnectionStatus() ?? 'disabled';
    const igAccounts = this.deps.repo.listBurnerAccounts('instagram');
    const igText =
      igAccounts.length === 0
        ? '*Belum ada akun tumbal Instagram.*'
        : igAccounts
            .map(
              (b) =>
                `• **#${b.id}** \`${b.label}\` — **${b.status}** (${b.hourlyReqCount} req/jam)${b.lastError ? ` • err: \`${b.lastError.slice(0, 40)}\`` : ''}`,
            )
            .join('\n');

    const embed = new EmbedBuilder()
      .setColor(0xeb459e)
      .setTitle('4️⃣ Pengaturan Akun (WhatsApp & Instagram)')
      .setDescription(
        [
          notice ? `> ${notice}\n` : '',
          `**🟢 WhatsApp Baileys:** \`${waStatus}\``,
          '',
          `**📸 Pool Akun Tumbal Instagram (${igAccounts.length}):**`,
          igText,
          '',
          '*Catatan: TikTok memakai `yt-dlp` sehingga tidak membutuhkan akun login.*',
        ]
          .filter((v) => v !== '')
          .join('\n'),
      );

    const components: Array<ActionRowBuilder<any>> = [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:acc:wa_modal').setLabel('🟢 Pairing WhatsApp').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('hub:acc:ig_add').setLabel('📸 Tambah Akun IG').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('hub:home').setLabel('⬅️ Menu Utama').setStyle(ButtonStyle.Secondary),
      ),
    ];

    if (igAccounts.length > 0) {
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('hub:acc:ig_toggle')
            .setPlaceholder('Reset cooldown / toggle status akun tumbal IG...')
            .addOptions(
              igAccounts.slice(0, 25).map((b) => ({
                label: `#${b.id} ${b.label} (${b.status})`.slice(0, 100),
                description: b.status === 'active' ? 'Klik untuk nonaktifkan' : 'Klik untuk aktifkan & reset cooldown',
                value: `${b.id}:${b.status === 'active' ? 'disabled' : 'active'}`,
              })),
            ),
        ),
      );
    }

    return { embeds: [embed], components };
  }

  private buildContentPayload(notice?: string): HubReplyPayload {
    const pending = this.deps.repo.listPendingQueue(5);
    const scheduled = this.deps.repo.listScheduledQueue(5);
    const recent = this.deps.repo.searchArchivedItems({ days: 21, limit: 5 });

    const fmt = (items: typeof recent) =>
      items.length === 0
        ? '*(kosong)*'
        : items
            .map((it) => `• \`${it.archiveCode}\` [${it.platform}/${it.status}] **${it.authorName}**: ${it.caption.slice(0, 45)}`)
            .join('\n');

    const embed = new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle('📦 Antrean, Arsip, Reshare, Digest & Post')
      .setDescription(
        [
          notice ? `> ${notice}\n` : '',
          `**📥 Antrean Moderasi (${pending.length}):**\n${fmt(pending)}`,
          '',
          `**⏰ Terjadwal (${scheduled.length}):**\n${fmt(scheduled)}`,
          '',
          `**🗂️ 5 Arsip Terbaru:**\n${fmt(recent)}`,
        ]
          .filter((v) => v !== '')
          .join('\n')
          .slice(0, 4000),
      );

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('hub:tgt:ingest_modal').setLabel('📥 Tarik 1 Link').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('hub:cnt:search_modal').setLabel('🔎 Cari Arsip').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('hub:cnt:reshare_modal').setLabel('🔁 Reshare Arsip').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('hub:cnt:digest_modal').setLabel('📰 Buat Digest').setStyle(ButtonStyle.Primary),
    );

    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('hub:cnt:edit_modal').setLabel('✏️ Edit Post Terbit').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('hub:cnt:recall_modal').setLabel('🗑️ Tarik (Recall) Post').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('hub:home').setLabel('⬅️ Menu Utama').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row1, row2] };
  }

  private async buildSystemPayload(notice?: string): Promise<HubReplyPayload> {
    const statusEmbed = await this.deps.dashboard.buildStatusEmbed();
    const dlqJobs = this.deps.repo.listUnresolvedDlq(10);
    if (notice) {
      statusEmbed.setDescription(`> ${notice}`);
    }
    const allPaused = this.deps.repo.isPlatformPaused('all');

    const components: Array<ActionRowBuilder<any>> = [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:sys:refresh').setLabel('🔄 Refresh Dashboard').setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(allPaused ? 'hub:sys:resume_all' : 'hub:sys:pause_all')
          .setLabel(allPaused ? '▶️ Lanjutkan Semua' : '⏸️ Jeda Semua')
          .setStyle(allPaused ? ButtonStyle.Success : ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('hub:sys:cfg_modal').setLabel('🔧 Atur Vault & Upload').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('hub:home').setLabel('⬅️ Menu Utama').setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('hub:sys:pause_platform')
          .setPlaceholder('Jeda / lanjutkan scraping per platform...')
          .addOptions(
            (['wa', 'instagram', 'tiktok'] as const).map((p) => {
              const paused = this.deps.repo.isPlatformPaused(p);
              return {
                label: `${paused ? '▶️ Lanjutkan' : '⏸️ Jeda'} ${p.toUpperCase()}`,
                description: paused ? 'Saat ini dijeda — klik untuk lanjutkan' : 'Saat ini aktif — klik untuk jeda',
                value: `${p}:${paused ? 'resume' : 'pause'}`,
              };
            }),
          ),
      ),
    ];

    if (dlqJobs.length > 0) {
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('hub:sys:dlq_retry')
            .setPlaceholder(`🚨 Coba ulangi DLQ yang gagal (${dlqJobs.length})...`)
            .addOptions(
              dlqJobs.slice(0, 25).map((j) => ({
                label: `Retry DLQ #${j.id} (${j.attempts}x gagal)`.slice(0, 100),
                description: j.errorMessage.slice(0, 100),
                value: String(j.id),
              })),
            ),
        ),
      );
    }

    return { embeds: [statusEmbed], components };
  }

  async handleSlashHub(i: ChatInputCommandInteraction): Promise<void> {
    const auth = this.requireLevel(i, 'moderator');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return;
    }
    await i.reply({ ...this.buildHomePayload(), flags: MessageFlags.Ephemeral });
  }

  async handleButton(i: ButtonInteraction): Promise<boolean> {
    if (!i.customId.startsWith('hub:')) return false;

    const parts = i.customId.split(':');
    const group = parts[1];
    const action = parts[2];
    const arg = parts[3];

    if (group === 'open') {
      const auth = this.requireLevel(i, 'moderator');
      if (!auth.ok) {
        await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
        return true;
      }
      await i.reply({ ...this.buildHomePayload(), flags: MessageFlags.Ephemeral });
      return true;
    }

    if (group === 'dash_refresh') {
      const auth = this.requireLevel(i, 'moderator');
      if (!auth.ok) {
        await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
        return true;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await this.deps.dashboard.refreshPinnedDashboard();
      await i.editReply({ content: '✅ Live Dashboard berhasil diperbarui!' });
      return true;
    }

    const needsSuper =
      (group === 'sec' && SUPER_ADMIN_SECTIONS.has(action ?? '')) ||
      (group === 'tgt' && action !== 'ingest_modal') ||
      group === 'dst' ||
      group === 'tpl' ||
      group === 'rt' ||
      group === 'acc' ||
      (group === 'sys' && action !== 'refresh');

    const auth = this.requireLevel(i, needsSuper ? 'super_admin' : 'moderator');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return true;
    }

    if (group === 'home') {
      await i.update(this.buildHomePayload());
      return true;
    }

    if (group === 'sec') {
      if (action === 'targets') {
        await i.update(this.buildTargetsPayload());
        return true;
      }
      if (action === 'dests') {
        await i.update(this.buildDestsPayload());
        return true;
      }
      if (action === 'routes') {
        await i.update(this.buildRoutesPayload());
        return true;
      }
      if (action === 'accounts') {
        await i.update(this.buildAccountsPayload());
        return true;
      }
      if (action === 'content') {
        await i.update(this.buildContentPayload());
        return true;
      }
      if (action === 'system') {
        await i.deferUpdate();
        await i.editReply(await this.buildSystemPayload());
        return true;
      }
    }

    // TARGETS actions
    if (group === 'tgt') {
      if (action === 'add_pick') {
        const embed = new EmbedBuilder()
          .setColor(0x57f287)
          .setTitle('➕ Tambah Sumber Konten (Langkah 1/2)')
          .setDescription('Pilih platform yang ingin dipantau:');
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('hub:tgt:add_modal:tiktok').setLabel('🎵 TikTok').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('hub:tgt:add_modal:instagram').setLabel('📸 Instagram').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('hub:tgt:add_modal:wa').setLabel('🟢 WhatsApp Channel').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('hub:sec:targets').setLabel('⬅️ Batal').setStyle(ButtonStyle.Secondary),
        );
        await i.update({ embeds: [embed], components: [row] });
        return true;
      }

      if (action === 'add_modal' && arg) {
        const platLabel = arg === 'wa' ? 'WA Channel' : arg === 'instagram' ? 'Instagram' : 'TikTok';
        const modal = new ModalBuilder().setCustomId(`hub:m:tgt_add:${arg}`).setTitle(`Tambah Target ${platLabel}`);
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('identifier')
              .setLabel(arg === 'wa' ? 'JID (xxx@newsletter) / Link WA Channel' : `Username ${platLabel} (tanpa @)`)
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('display_name')
              .setLabel('Nama Tampilan (opsional)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('mode')
              .setLabel('Mode: moderation atau auto')
              .setStyle(TextInputStyle.Short)
              .setValue('moderation')
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('interval_min')
              .setLabel('Interval cek (menit, min 5)')
              .setStyle(TextInputStyle.Short)
              .setValue(arg === 'instagram' ? '20' : '15')
              .setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }

      if (action === 'ingest_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:ingest').setTitle('📥 Tarik 1 Postingan Manual');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('url')
              .setLabel('Tempel URL postingan IG atau TikTok')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }

      const id = Number(arg);
      if (action === 'check') {
        const target = this.deps.repo.getTargetById(id);
        if (!target) {
          await i.update(this.buildTargetsPayload('ℹ️ Target tidak ditemukan.'));
          return true;
        }
        await i.deferUpdate();
        const res = await this.deps.scheduler.pollTargetNow(target);
        await i.editReply(this.buildTargetDetailPayload(id, `${res.ok ? '✅' : '⚠️'} Cek sekarang: ${res.message}`));
        return true;
      }

      if (action === 'mode') {
        const target = this.deps.repo.getTargetById(id);
        if (!target) {
          await i.update(this.buildTargetsPayload('ℹ️ Target tidak ditemukan.'));
          return true;
        }
        const next = target.mode === 'auto' ? 'moderation' : 'auto';
        this.deps.repo.updateTarget(id, { mode: next });
        this.deps.repo.addAuditLog(i.user.id, 'target.edit', { id, mode: next });
        await i.update(this.buildTargetDetailPayload(id, `✅ Mode diubah menjadi \`${next}\`.`));
        return true;
      }

      if (action === 'toggle') {
        const target = this.deps.repo.getTargetById(id);
        if (!target) {
          await i.update(this.buildTargetsPayload('ℹ️ Target tidak ditemukan.'));
          return true;
        }
        const nextEnabled = !target.isEnabled;
        this.deps.repo.updateTarget(id, { isEnabled: nextEnabled });
        this.deps.repo.addAuditLog(i.user.id, 'target.edit', { id, enabled: nextEnabled });
        await i.update(this.buildTargetDetailPayload(id, `✅ Target ${nextEnabled ? 'diaktifkan' : 'dinonaktifkan'}.`));
        return true;
      }

      if (action === 'style') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest || dest.type !== 'discord_webhook') {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan Discord tidak ditemukan.'));
          return true;
        }
        const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(dest);
        const order: DiscordDisplayStyle[] = ['minimal', 'embed_clean', 'embed_full'];
        const curIdx = order.indexOf(cfg.displayStyle ?? 'minimal');
        const nextStyle = order[(curIdx + 1) % order.length]!;
        this.deps.repo.updateDestinationConfig(id, { ...cfg, displayStyle: nextStyle });
        await i.update(this.buildDestDetailPayload(id, `✅ Gaya tampilan diubah ke \`${nextStyle}\`.`));
        return true;
      }

      if (action === 'profile') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest || dest.type !== 'discord_webhook') {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan Discord tidak ditemukan.'));
          return true;
        }
        const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(dest);
        const nextPreserve = !cfg.preserveWebhookProfile;
        this.deps.repo.updateDestinationConfig(id, { ...cfg, preserveWebhookProfile: nextPreserve });
        await i.update(
          this.buildDestDetailPayload(
            id,
            `✅ Profil pengirim: \`${nextPreserve ? 'Identitas Webhook Asli' : 'Otomatis Nama Sumber'}\`.`,
          ),
        );
        return true;
      }

      if (action === 'translate') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest || dest.type !== 'discord_webhook') {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan Discord tidak ditemukan.'));
          return true;
        }
        const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(dest);
        const nextTrans = !cfg.autoTranslateJp;
        this.deps.repo.updateDestinationConfig(id, { ...cfg, autoTranslateJp: nextTrans });
        await i.update(
          this.buildDestDetailPayload(
            id,
            `✅ Auto-Translate Jepang → ID/EN: \`${nextTrans ? 'AKTIF' : 'NONAKTIF'}\`.`,
          ),
        );
        return true;
      }

      if (action === 'del') {
        this.deps.repo.deleteTarget(id);
        this.deps.repo.addAuditLog(i.user.id, 'target.remove', { id });
        await i.update(this.buildTargetsPayload(`🗑️ Target #${id} dihapus (arsip lama tetap aman).`));
        return true;
      }
    }

    // DESTINATIONS & TEMPLATES actions
    if (group === 'dst') {
      if (action === 'pick_existing') {
        await i.deferUpdate();
        const guild = i.guild;
        if (!guild) {
          await i.editReply(this.buildDestsPayload('❌ Server tidak ditemukan.'));
          return true;
        }
        const hooks = await guild.fetchWebhooks();
        const usable = [...hooks.values()].filter((w) => Boolean(w.token));
        if (usable.length === 0) {
          await i.editReply(this.buildDestsPayload('ℹ️ Tidak ditemukan webhook aktif yang bisa dipakai di server ini.'));
          return true;
        }
        const embed = new EmbedBuilder()
          .setColor(0x57f287)
          .setTitle('🔗 Pakai Webhook Lama yang Sudah Ada')
          .setDescription(
            'Pilih webhook milikmu dari daftar di bawah — bot akan langsung memakai **nama & foto profil asli webhook tersebut** dengan tampilan **Minimalis** (tanpa membuat webhook baru!).',
          );
        const row1 = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('hub:dst:add_existing_wh')
            .setPlaceholder('Pilih webhook lama di server...')
            .addOptions(
              usable.slice(0, 25).map((w) => {
                const chName = guild.channels.cache.get(w.channelId)?.name ?? w.channelId;
                return {
                  label: `${w.name}`.slice(0, 100),
                  description: `Channel: #${chName}`.slice(0, 100),
                  value: w.id,
                };
              }),
            ),
        );
        const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('hub:sec:dests').setLabel('⬅️ Kembali').setStyle(ButtonStyle.Secondary),
        );
        await i.editReply({ embeds: [embed], components: [row1, row2] });
        return true;
      }

      if (action === 'webhook_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:dest_webhook').setTitle('🌐 Tambah Outbound Webhook');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('name').setLabel('Nama Tujuan (unik, cth: web-kawaragi)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('url').setLabel('URL Endpoint HTTPS penerima').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('secret').setLabel('Secret HMAC-SHA256').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('mode').setLabel('Mode: multipart atau json').setValue('multipart').setStyle(TextInputStyle.Short).setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }

      const id = Number(arg);
      if (action === 'test') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest) {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan tidak ditemukan.'));
          return true;
        }
        await i.deferUpdate();
        const pub = this.deps.dispatcher.getPublisher(dest.type);
        if (!pub) {
          await i.editReply(this.buildDestDetailPayload(id, '❌ Publisher plugin tidak tersedia.'));
          return true;
        }
        const health = await pub.healthCheck(dest);
        await i.editReply(
          this.buildDestDetailPayload(id, `${health.ok ? '✅ Koneksi sehat' : '❌ Koneksi bermasalah'}: ${health.detail}`),
        );
        return true;
      }

      if (action === 'style') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest || dest.type !== 'discord_webhook') {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan Discord tidak ditemukan.'));
          return true;
        }
        const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(dest);
        const order: DiscordDisplayStyle[] = ['minimal', 'embed_clean', 'embed_full'];
        const curIdx = order.indexOf(cfg.displayStyle ?? 'minimal');
        const nextStyle = order[(curIdx + 1) % order.length]!;
        this.deps.repo.updateDestinationConfig(id, { ...cfg, displayStyle: nextStyle });
        await i.update(this.buildDestDetailPayload(id, `✅ Gaya tampilan diubah ke \`${nextStyle}\`.`));
        return true;
      }

      if (action === 'profile') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest || dest.type !== 'discord_webhook') {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan Discord tidak ditemukan.'));
          return true;
        }
        const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(dest);
        const nextPreserve = !cfg.preserveWebhookProfile;
        this.deps.repo.updateDestinationConfig(id, { ...cfg, preserveWebhookProfile: nextPreserve });
        await i.update(
          this.buildDestDetailPayload(
            id,
            `✅ Profil pengirim: \`${nextPreserve ? 'Identitas Webhook Asli' : 'Otomatis Nama Sumber'}\`.`,
          ),
        );
        return true;
      }

      if (action === 'translate') {
        const dest = this.deps.repo.getDestinationById(id);
        if (!dest || dest.type !== 'discord_webhook') {
          await i.update(this.buildDestsPayload('ℹ️ Tujuan Discord tidak ditemukan.'));
          return true;
        }
        const cfg = this.deps.repo.decryptDestinationConfig<DestinationConfigDiscord>(dest);
        const nextTrans = !cfg.autoTranslateJp;
        this.deps.repo.updateDestinationConfig(id, { ...cfg, autoTranslateJp: nextTrans });
        await i.update(
          this.buildDestDetailPayload(
            id,
            `✅ Auto-Translate Jepang → ID/EN: \`${nextTrans ? 'AKTIF' : 'NONAKTIF'}\`.`,
          ),
        );
        return true;
      }

      if (action === 'del') {
        this.deps.repo.deleteDestination(id);
        this.deps.repo.addAuditLog(i.user.id, 'dest.remove', { id });
        await i.update(this.buildDestsPayload(`🗑️ Tujuan #${id} dihapus.`));
        return true;
      }
    }

    if (group === 'tpl' && action === 'modal') {
      const modal = new ModalBuilder().setCustomId('hub:m:tpl').setTitle('🎨 Buat / Edit Template Pesan');
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('name').setLabel('Nama Template (unik, cth: sosmed)').setStyle(TextInputStyle.Short).setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('header')
            .setLabel('Header opsional (cth: ✨ {{source_name}})')
            .setStyle(TextInputStyle.Short)
            .setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('body')
            .setLabel('Format isi ({{caption}}, {{archive_code}})')
            .setStyle(TextInputStyle.Paragraph)
            .setValue('{{caption}}')
            .setRequired(true),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('footer').setLabel('Footer (opsional)').setStyle(TextInputStyle.Short).setRequired(false),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('reactions')
            .setLabel('Auto-emoji reaksi pisah koma (cth: 🔥,❤️)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false),
        ),
      );
      await i.showModal(modal);
      return true;
    }

    // ROUTES wizard step 1
    if (group === 'rt' && action === 'pick_tgt') {
      const targets = this.deps.repo.listTargets();
      const dests = this.deps.repo.listDestinations();
      if (targets.length === 0 || dests.length === 0) {
        await i.update(
          this.buildRoutesPayload(
            '⚠️ Pastikan sudah ada minimal 1 **Channel Tujuan (1️⃣)** dan 1 **Sumber Konten (2️⃣)** sebelum membuat jalur routing.',
          ),
        );
        return true;
      }
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle('🔀 Sambungkan Jalur (Langkah 1/3 — Pilih Sumber)')
        .setDescription('Pilih sumber konten (**Target**) yang ingin diarahkan ke channel tujuan:');
      const row1 = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('hub:rt:tgt')
          .setPlaceholder('Pilih Sumber Konten (Target)...')
          .addOptions(
            targets.slice(0, 25).map((t) => ({
              label: `#${t.id} [${t.platform.toUpperCase()}] ${t.displayName}`.slice(0, 100),
              description: t.identifier.slice(0, 100),
              value: String(t.id),
            })),
          ),
      );
      const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:sec:routes').setLabel('⬅️ Batal').setStyle(ButtonStyle.Secondary),
      );
      await i.update({ embeds: [embed], components: [row1, row2] });
      return true;
    }

    // ROUTES wizard step 3 -> step 4 (filter & optional mention role)
    if (group === 'rt' && action === 'save' && arg) {
      const [tStr, dStr, modeRaw, kwPreset] = arg.split('_');
      const targetId = Number(tStr);
      const destId = Number(dStr);
      const modeOverride: 'auto' | 'moderation' | null =
        modeRaw === 'auto' ? 'auto' : modeRaw === 'moderation' ? 'moderation' : null;
      const includeKeywords =
        kwPreset === 'soya'
          ? ['soya', '黒川想矢', 'kurokawa', '想矢']
          : kwPreset === 'hinata'
            ? ['hinata', '柊木陽太', 'hiiragi', '陽太']
            : [];
      const rule = this.deps.repo.createRoutingRule({
        targetId,
        destinationId: destId,
        contentTypeFilter: '*',
        modeOverride,
        includeKeywords,
        excludeKeywords: [],
        mentionRoleId: null,
      });
      this.deps.repo.addAuditLog(i.user.id, 'route.add', {
        ruleId: rule.id,
        targetId,
        destinationId: destId,
        modeOverride,
        includeKeywords,
      });
      const kwLabel = kwPreset === 'soya' ? '🐳 Khusus Soya' : kwPreset === 'hinata' ? '🐣 Khusus Hinata' : 'Semua pesan';
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`✅ Jalur Routing #${rule.id} Tersambung!`)
        .setDescription(
          `• **Filter:** \`${kwLabel}\` | **Mode:** \`${modeOverride ?? 'ikut target'}\`\n\n*(Opsional)* Pilih **Role Auto-Mention** di dropdown bawah (cth: \`@⭐soya\` atau \`@🐥Hinata\`), atau klik **Selesai**:`,
        );
      const row1 = new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId(`hub:rt:mention:${rule.id}`)
          .setPlaceholder('🔔 (Opsional) Pilih Role untuk Auto-Mention...'),
      );
      const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:sec:routes').setLabel('✅ Selesai tanpa Mention').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('hub:home').setLabel('🏠 Menu Utama').setStyle(ButtonStyle.Secondary),
      );
      await i.update({ embeds: [embed], components: [row1, row2] });
      return true;
    }

    // ACCOUNTS actions
    if (group === 'acc') {
      if (action === 'wa_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:wa_pair').setTitle('🟢 Pairing WhatsApp Baileys');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('phone')
              .setLabel('Nomor WA cadangan (format 628xxxxxxxxxx)')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }

      if (action === 'ig_add') {
        const modal = new ModalBuilder().setCustomId('modal:ig_add').setTitle('Tambah / Update Sesi Akun Tumbal IG');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('label')
              .setLabel('Label Akun Tumbal (unik, cth: ig_tumbal_1)')
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('session_json')
              .setLabel('JSON Session instagrapi (terenkripsi)')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('proxy_url')
              .setLabel('Proxy URL (opsional, kosongkan jika lokal)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
        );
        await i.showModal(modal);
        return true;
      }
    }

    // CONTENT actions
    if (group === 'cnt') {
      if (action === 'search_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:search').setTitle('🔎 Cari Arsip Media Vault');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('query')
              .setLabel('Kata kunci / ARC-code (kosong = terbaru)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false),
          ),
        );
        await i.showModal(modal);
        return true;
      }
      if (action === 'reshare_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:reshare').setTitle('🔁 Reshare Konten Arsip');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('code').setLabel('Kode Arsip (cth: ARC-0001)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('dest_id').setLabel('Destination ID tujuan (cth: 1)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('caption').setLabel('Caption baru (opsional)').setStyle(TextInputStyle.Paragraph).setRequired(false),
          ),
        );
        await i.showModal(modal);
        return true;
      }
      if (action === 'digest_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:digest').setTitle('📰 Buat Rekap Digest');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('title').setLabel('Judul Rekap (cth: Rekap Mingguan)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('codes').setLabel('Kode Arsip pisah koma (ARC-0001,ARC-0002)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('dest_id').setLabel('Destination ID tujuan (cth: 1)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }
      if (action === 'edit_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:post_edit').setTitle('✏️ Edit Caption Post Terbit');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('code').setLabel('Kode Arsip (cth: ARC-0001)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('caption').setLabel('Caption Baru').setStyle(TextInputStyle.Paragraph).setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }
      if (action === 'recall_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:post_recall').setTitle('🗑️ Tarik & Hapus Post Terbit');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId('code').setLabel('Kode Arsip yang ditarik (cth: ARC-0001)').setStyle(TextInputStyle.Short).setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }
    }

    // SYSTEM actions
    if (group === 'sys') {
      if (action === 'refresh') {
        await i.deferUpdate();
        await this.deps.dashboard.refreshPinnedDashboard();
        await i.editReply(await this.buildSystemPayload('✅ Dashboard & status berhasil di-refresh!'));
        return true;
      }
      if (action === 'pause_all' || action === 'resume_all') {
        const paused = action === 'pause_all';
        this.deps.repo.setPlatformPaused('all', paused);
        this.deps.repo.addAuditLog(i.user.id, paused ? 'system.pause' : 'system.resume', { scope: 'all' });
        await i.deferUpdate();
        await this.deps.dashboard.refreshPinnedDashboard();
        await i.editReply(
          await this.buildSystemPayload(paused ? '⏸️ Semua scraping dijeda.' : '▶️ Semua scraping dilanjutkan.'),
        );
        return true;
      }
      if (action === 'cfg_modal') {
        const modal = new ModalBuilder().setCustomId('hub:m:sys_cfg').setTitle('🔧 Pengaturan Vault & Upload');
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('retention_days')
              .setLabel('Retensi Arsip (hari, 1–365)')
              .setValue(String(this.deps.vault.getRetentionDays()))
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('max_vault_gb')
              .setLabel('Kuota Maks Media Vault (GB)')
              .setValue(String(this.deps.vault.getMaxVaultGb()))
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('discord_max_upload_mb')
              .setLabel('Batas Upload Discord (10 / 50 / 100 MB)')
              .setValue(String(this.deps.vault.getDiscordMaxUploadMb()))
              .setStyle(TextInputStyle.Short)
              .setRequired(true),
          ),
        );
        await i.showModal(modal);
        return true;
      }
    }

    // Guaranteed fallback so no hub:* button ever goes unresponsive
    await i.reply({
      content: `⚠️ Aksi tombol tidak dikenal (\`${i.customId}\`). Silakan ketik \`/hub\` untuk membuka menu terbaru.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  async handleStringSelect(i: StringSelectMenuInteraction): Promise<boolean> {
    if (!i.customId.startsWith('hub:')) return false;

    const auth = this.requireLevel(i, 'super_admin');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return true;
    }

    const val = i.values[0];
    if (!val) {
      await i.reply({ content: 'Tidak ada pilihan yang dipilih.', flags: MessageFlags.Ephemeral });
      return true;
    }

    if (i.customId === 'hub:tgt:select') {
      await i.update(this.buildTargetDetailPayload(Number(val)));
      return true;
    }

    if (i.customId === 'hub:dst:select') {
      await i.update(this.buildDestDetailPayload(Number(val)));
      return true;
    }

    if (i.customId === 'hub:dst:add_existing_wh') {
      await i.deferUpdate();
      const guild = i.guild;
      if (!guild) {
        await i.editReply(this.buildDestsPayload('❌ Server tidak ditemukan.'));
        return true;
      }
      const hooks = await guild.fetchWebhooks();
      const wh = hooks.get(val);
      if (!wh || !wh.token) {
        await i.editReply(this.buildDestsPayload('❌ Webhook tidak ditemukan atau tidak punya token akses.'));
        return true;
      }
      const chName = guild.channels.cache.get(wh.channelId)?.name ?? wh.channelId;
      const baseName = wh.name.trim().slice(0, 40) || `wh-${wh.id.slice(-4)}`;
      const uniqueName = this.deps.repo.getDestinationByName(baseName)
        ? `${baseName}-${wh.id.slice(-4)}`
        : baseName;

      const dest = this.deps.repo.createDestination({
        type: 'discord_webhook',
        name: uniqueName,
        templateId: null,
        config: {
          channelId: wh.channelId,
          channelName: chName,
          webhookId: wh.id,
          webhookToken: wh.token,
          webhookUrl: wh.url,
          preserveWebhookProfile: true,
          displayStyle: 'minimal',
        },
      });
      this.deps.repo.addAuditLog(i.user.id, 'dest.add_existing_webhook', { destId: dest.id, webhookId: wh.id, channelId: wh.channelId });
      await i.editReply(
        this.buildDestsPayload(
          `✅ Webhook lama **${wh.name}** (<#${wh.channelId}>) terhubung sebagai Tujuan **#${dest.id}** (Profil Asli + Gaya Minimalis)!`,
        ),
      );
      return true;
    }

    if (i.customId.startsWith('hub:dst:set_tpl:')) {
      const destId = Number(i.customId.split(':')[3]);
      const tplId = val === 'none' ? null : Number(val);
      this.deps.repo.updateDestinationTemplate(destId, tplId);
      await i.update(this.buildDestDetailPayload(destId, `✅ Template tujuan #${destId} diperbarui.`));
      return true;
    }

    if (i.customId === 'hub:rt:tgt') {
      const targetId = Number(val);
      const target = this.deps.repo.getTargetById(targetId);
      const dests = this.deps.repo.listDestinations();
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle('🔀 Sambungkan Jalur (Langkah 2/3 — Pilih Tujuan)')
        .setDescription(`Sumber dipilih: **${target?.displayName ?? `#${targetId}`}**\nSekarang pilih channel tujuan pengiriman:`);
      const row1 = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`hub:rt:dst:${targetId}`)
          .setPlaceholder('Pilih Channel Tujuan...')
          .addOptions(
            dests.slice(0, 25).map((d) => ({
              label: `#${d.id} ${d.name}`.slice(0, 100),
              description: d.type,
              value: String(d.id),
            })),
          ),
      );
      const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('hub:sec:routes').setLabel('⬅️ Batal').setStyle(ButtonStyle.Secondary),
      );
      await i.update({ embeds: [embed], components: [row1, row2] });
      return true;
    }

    if (i.customId.startsWith('hub:rt:dst:')) {
      const targetId = Number(i.customId.split(':')[3]);
      const destId = Number(val);
      const target = this.deps.repo.getTargetById(targetId);
      const dest = this.deps.repo.getDestinationById(destId);
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle('🔀 Sambungkan Jalur (Langkah 3/3 — Mode & Filter)')
        .setDescription(
          `• **Sumber:** \`${target?.displayName ?? `#${targetId}`}\`\n• **Tujuan:** \`${dest?.name ?? `#${destId}`}\`\n\nPilih mode & filter cerdas untuk jalur ini:`,
        );
      const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`hub:rt:save:${targetId}_${destId}_inherit_all`)
          .setLabel('✅ Semua (Ikuti Target)')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`hub:rt:save:${targetId}_${destId}_moderation_all`)
          .setLabel('📥 Semua (Moderasi)')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`hub:rt:save:${targetId}_${destId}_auto_all`)
          .setLabel('⚡ Semua (Auto)')
          .setStyle(ButtonStyle.Success),
      );
      const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`hub:rt:save:${targetId}_${destId}_auto_soya`)
          .setLabel('🐳 Filter Soya (Auto)')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`hub:rt:save:${targetId}_${destId}_auto_hinata`)
          .setLabel('🐣 Filter Hinata (Auto)')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('hub:sec:routes').setLabel('⬅️ Batal').setStyle(ButtonStyle.Secondary),
      );
      await i.update({ embeds: [embed], components: [row1, row2] });
      return true;
    }

    if (i.customId === 'hub:rt:del_select') {
      const id = Number(val);
      this.deps.repo.deleteRoutingRule(id);
      this.deps.repo.addAuditLog(i.user.id, 'route.remove', { id });
      await i.update(this.buildRoutesPayload(`🗑️ Jalur routing #${id} dihapus.`));
      return true;
    }

    if (i.customId === 'hub:acc:ig_toggle') {
      const [idStr, nextStatus] = val.split(':');
      const id = Number(idStr);
      const status = nextStatus === 'disabled' ? 'disabled' : 'active';
      const acc = this.deps.repo.updateBurnerStatus(id, status, { cooldownUntil: null, lastError: null });
      await i.update(
        this.buildAccountsPayload(
          acc ? `✅ Akun IG **#${id}** (\`${acc.label}\`) diset menjadi \`${status}\`.` : `Akun #${id} tidak ditemukan.`,
        ),
      );
      return true;
    }

    if (i.customId === 'hub:sys:pause_platform') {
      const [plat, act] = val.split(':') as ['wa' | 'instagram' | 'tiktok', 'pause' | 'resume'];
      const paused = act === 'pause';
      this.deps.repo.setPlatformPaused(plat, paused);
      this.deps.repo.addAuditLog(i.user.id, paused ? 'system.pause' : 'system.resume', { scope: plat });
      await i.deferUpdate();
      await this.deps.dashboard.refreshPinnedDashboard();
      await i.editReply(
        await this.buildSystemPayload(`${paused ? '⏸️' : '▶️'} Scraping **${plat.toUpperCase()}** ${paused ? 'dijeda' : 'dilanjutkan'}.`),
      );
      return true;
    }

    if (i.customId === 'hub:sys:dlq_retry') {
      const jobId = Number(val);
      await i.deferUpdate();
      const res = await this.deps.dispatcher.retryDeadLetterJob(jobId, i.user.id);
      await i.editReply(
        await this.buildSystemPayload(
          res.ok ? `✅ DLQ #${jobId} berhasil dikirim ulang!` : `❌ Retry DLQ #${jobId} gagal: ${res.error}`,
        ),
      );
      return true;
    }

    await i.reply({
      content: `⚠️ Pilihan menu tidak dikenal (\`${i.customId}\`). Ketik \`/hub\` untuk membuka menu terbaru.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  async handleRoleSelect(i: RoleSelectMenuInteraction): Promise<boolean> {
    if (!i.customId.startsWith('hub:rt:mention:')) return false;

    const auth = this.requireLevel(i, 'super_admin');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return true;
    }

    const ruleId = Number(i.customId.split(':')[3]);
    const role = i.roles.first();
    if (!role) {
      await i.update(this.buildRoutesPayload('ℹ️ Tidak ada role yang dipilih.'));
      return true;
    }
    this.deps.repo.db
      .prepare('UPDATE routing_rules SET mention_role_id = ? WHERE id = ?')
      .run(role.id, ruleId);
    this.deps.repo.addAuditLog(i.user.id, 'route.mention', { ruleId, roleId: role.id });
    await i.update(this.buildRoutesPayload(`✅ Auto-Mention <@&${role.id}> dipasang ke Jalur Routing **#${ruleId}**!`));
    return true;
  }

  async handleChannelSelect(i: ChannelSelectMenuInteraction): Promise<boolean> {
    if (i.customId !== 'hub:dst:add_ch') return false;

    const auth = this.requireLevel(i, 'super_admin');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return true;
    }

    const picked = i.channels.first();
    if (!picked) {
      await i.update(this.buildDestsPayload('❌ Tidak ada channel yang dipilih.'));
      return true;
    }

    await i.deferUpdate();

    // Always fetch full guild channel so createWebhook is guaranteed available
    const fetched = await i.client.channels.fetch(picked.id).catch(() => null);
    if (!fetched || (fetched.type !== ChannelType.GuildText && fetched.type !== ChannelType.GuildAnnouncement)) {
      await i.editReply(this.buildDestsPayload('❌ Pilih channel Text atau Announcement yang bisa diakses bot.'));
      return true;
    }

    const textCh = fetched as TextChannel;
    const baseName = textCh.name.replace(/^[^a-zA-Z0-9]+/, '').slice(0, 40) || `ch-${textCh.id.slice(-4)}`;
    let uniqueName = baseName;
    if (this.deps.repo.getDestinationByName(uniqueName)) {
      uniqueName = `${baseName}-${textCh.id.slice(-4)}`;
    }

    try {
      const webhook = await textCh.createWebhook({ name: `KeigoHub • ${uniqueName}`.slice(0, 80) });
      const dest = this.deps.repo.createDestination({
        type: 'discord_webhook',
        name: uniqueName,
        templateId: null,
        config: {
          channelId: textCh.id,
          channelName: textCh.name,
          webhookId: webhook.id,
          webhookToken: webhook.token ?? '',
          webhookUrl: webhook.url,
          preserveWebhookProfile: false,
          displayStyle: 'minimal',
        },
      });
      this.deps.repo.addAuditLog(i.user.id, 'dest.add_discord', { destId: dest.id, channelId: textCh.id });
      await i.editReply(
        this.buildDestsPayload(
          `✅ Channel <#${textCh.id}> terdaftar sebagai tujuan **#${dest.id}** (\`${dest.name}\`)! Lanjut ke **3️⃣ Sambungkan Jalur** untuk menghubungkan dengan target.`,
        ),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await i.editReply(
        this.buildDestsPayload(`❌ Gagal buat webhook di <#${textCh.id}>: ${msg}. Pastikan bot punya izin Manage Webhooks di channel tersebut.`),
      );
    }
    return true;
  }

  async handleModal(i: ModalSubmitInteraction): Promise<boolean> {
    if (!i.customId.startsWith('hub:m:')) return false;

    const parts = i.customId.split(':');
    const action = parts[2];
    const arg = parts[3];

    const needsSuper =
      action === 'tgt_add' || action === 'dest_webhook' || action === 'tpl' || action === 'wa_pair' || action === 'sys_cfg';
    const auth = this.requireLevel(i, needsSuper ? 'super_admin' : 'moderator');
    if (!auth.ok) {
      await i.reply({ content: auth.reason, flags: MessageFlags.Ephemeral });
      return true;
    }

    if (action === 'tgt_add' && (arg === 'wa' || arg === 'instagram' || arg === 'tiktok')) {
      const identifier = i.fields.getTextInputValue('identifier').trim().replace(/^@/, '');
      const displayName = i.fields.getTextInputValue('display_name').trim() || identifier;
      const modeRaw = i.fields.getTextInputValue('mode').trim().toLowerCase();
      const mode: 'auto' | 'moderation' = modeRaw === 'auto' ? 'auto' : 'moderation';
      const intervalMin = Math.max(5, Number(i.fields.getTextInputValue('interval_min').trim()) || 15);

      await i.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const target = this.deps.repo.createTarget({
          platform: arg,
          identifier,
          displayName,
          mode,
          seedMode: 'cursor_only',
          batchStories: true,
          contentTypes: DEFAULT_CONTENT_TYPES[arg],
          pollIntervalMin: intervalMin,
        });
        this.deps.repo.addAuditLog(i.user.id, 'target.add', { targetId: target.id, platform: arg, identifier });

        let extraNote = '';
        if (arg === 'wa' && this.deps.waIngestor?.getConnectionStatus() === 'open') {
          const syncRes = await this.deps.scheduler.pollTargetNow(target);
          extraNote = `\n${syncRes.ok ? '🟢' : '⚠️'} Auto-cek WA: ${syncRes.message}`;
        }

        await i.editReply(
          this.buildTargetsPayload(
            `✅ Target **#${target.id}** (\`${arg}\` / \`${displayName.slice(0, 45)}\`) ditambahkan!${extraNote}\n👉 Lanjut ke **3️⃣ Sambungkan Jalur** untuk menghubungkan ke channel tujuan.`,
          ),
        );
      } catch (err) {
        const msg = isUniqueConstraintError(err)
          ? `❌ Target \`${arg}\` / \`${identifier}\` sudah terdaftar.`
          : `❌ Gagal tambah target: ${err instanceof Error ? err.message : String(err)}`;
        await i.editReply({ content: msg });
      }
      return true;
    }

    if (action === 'dest_webhook') {
      const name = i.fields.getTextInputValue('name').trim();
      const url = i.fields.getTextInputValue('url').trim();
      const secret = i.fields.getTextInputValue('secret').trim();
      const modeRaw = i.fields.getTextInputValue('mode').trim().toLowerCase();
      const mode: 'multipart' | 'json' = modeRaw === 'json' ? 'json' : 'multipart';

      try {
        assertSafeOutboundUrl(url, { allowPrivate: this.deps.config.ALLOW_PRIVATE_WEBHOOKS });
      } catch (err) {
        await i.reply({
          content: `❌ URL Webhook ditolak: ${err instanceof Error ? err.message : String(err)}`,
          flags: MessageFlags.Ephemeral,
        });
        return true;
      }

      try {
        const dest = this.deps.repo.createDestination({
          type: 'outbound_webhook',
          name,
          templateId: null,
          config: { url, secret, mode },
        });
        this.deps.repo.addAuditLog(i.user.id, 'dest.add_webhook', { destId: dest.id, mode });
        await i.reply({
          ...this.buildDestsPayload(`✅ Outbound Webhook **#${dest.id}** (\`${dest.name}\`, mode \`${mode}\`) terdaftar!`),
          flags: MessageFlags.Ephemeral,
        });
      } catch (err) {
        const msg = isUniqueConstraintError(err)
          ? `❌ Tujuan bernama \`${name}\` sudah ada.`
          : `❌ Gagal daftar webhook: ${err instanceof Error ? err.message : String(err)}`;
        await i.reply({ content: msg, flags: MessageFlags.Ephemeral });
      }
      return true;
    }

    if (action === 'ingest') {
      const url = i.fields.getTextInputValue('url').trim();
      await i.deferReply({ flags: MessageFlags.Ephemeral });

      let igSession: string | null = null;
      if (url.includes('instagram.com')) {
        const burner = this.deps.repo.selectNextActiveBurner('instagram');
        if (burner) igSession = this.deps.repo.decryptBurnerSession(burner);
      }

      const res = await this.deps.worker.ingestUrl(url, igSession);
      if (res.status !== 'ok' || !res.item) {
        await i.editReply({ content: `❌ Gagal ingest URL: ${res.error_message ?? 'Unknown error'}` });
        return true;
      }

      const normalized = mapWorkerPayloadToNormalized(res.item, null);
      const ingested = await this.deps.traffic.ingestItem(normalized, { forceModeration: true });
      this.deps.repo.addAuditLog(i.user.id, 'manual.ingest', { url, archiveCode: ingested.item.archiveCode });
      await i.editReply({
        content: ingested.duplicate
          ? `ℹ️ Konten sudah ada di arsip (**${ingested.item.archiveCode}**).`
          : `✅ Berhasil masuk Media Vault & <#${this.deps.config.ADMIN_QUEUE_CHANNEL_ID}> dengan kode **${ingested.item.archiveCode}**!`,
      });
      return true;
    }

    if (action === 'tpl') {
      const name = i.fields.getTextInputValue('name').trim();
      const header = i.fields.getTextInputValue('header').trim();
      const body = i.fields.getTextInputValue('body').trim() || '{{caption}}';
      const footer = i.fields.getTextInputValue('footer').trim();
      const reactionsRaw = i.fields.getTextInputValue('reactions').trim();
      const autoReactions = reactionsRaw
        ? reactionsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const tpl = this.deps.repo.upsertTemplate({
        name,
        header,
        bodyFormat: body,
        footer,
        autoThread: true,
        autoReactions,
      });
      this.deps.repo.addAuditLog(i.user.id, 'template.set', { name: tpl.name });
      await i.reply({
        ...this.buildDestsPayload(`✅ Template \`${tpl.name}\` tersimpan! Pilih tujuan dari dropdown untuk memasang template ini.`),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (action === 'wa_pair') {
      if (!this.deps.waIngestor) {
        await i.reply({ content: '❌ WA Baileys sedang nonaktif (`WA_ENABLED=false`).', flags: MessageFlags.Ephemeral });
        return true;
      }
      const phone = i.fields.getTextInputValue('phone').trim();
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const code = await this.deps.waIngestor.requestPairingCode(phone);
      this.deps.repo.addAuditLog(i.user.id, 'account.wa_pair', { phoneSuffix: phone.slice(-4) });
      await i.editReply({
        content: `🔐 **Pairing Code WhatsApp Anda:** \`${code}\`\nBuka WA di HP → *Perangkat Tertaut* → *Tautkan dengan nomor telepon* → masukkan kode di atas.`,
      });
      return true;
    }

    if (action === 'search') {
      const query = i.fields.getTextInputValue('query').trim() || undefined;
      const items = this.deps.repo.searchArchivedItems({ query, days: 21, limit: 15 });
      const text =
        items.length === 0
          ? 'Tidak ditemukan item di arsip.'
          : items
              .map(
                (it) =>
                  `• \`${it.archiveCode}\` [${it.platform}/${it.status}] **${it.authorName}**: ${it.caption.slice(0, 65)}`,
              )
              .join('\n');
      await i.reply({ content: text.slice(0, 1950), flags: MessageFlags.Ephemeral });
      return true;
    }

    if (action === 'reshare') {
      const code = i.fields.getTextInputValue('code').trim().toUpperCase();
      const destId = Number(i.fields.getTextInputValue('dest_id').trim());
      const caption = i.fields.getTextInputValue('caption').trim() || null;
      if (!Number.isInteger(destId) || destId <= 0) {
        await i.reply({ content: '❌ Destination ID harus berupa angka positif.', flags: MessageFlags.Ephemeral });
        return true;
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.dispatcher.reshareItem(code, [destId], {
        actorId: i.user.id,
        customCaption: caption,
        mentionRoleId: null,
      });
      await i.editReply({
        content:
          res.ok && res.succeeded > 0
            ? `✅ Reshare **${code}** ke Tujuan #${destId} berhasil!`
            : `❌ Reshare gagal: ${res.error ?? 'cek DLQ di #admin-logs'}`,
      });
      return true;
    }

    if (action === 'digest') {
      const title = i.fields.getTextInputValue('title').trim();
      const codes = i.fields.getTextInputValue('codes').split(',').map((s) => s.trim()).filter(Boolean);
      const destId = Number(i.fields.getTextInputValue('dest_id').trim());
      if (!Number.isInteger(destId) || destId <= 0) {
        await i.reply({ content: '❌ Destination ID harus berupa angka positif.', flags: MessageFlags.Ephemeral });
        return true;
      }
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
      return true;
    }

    if (action === 'post_edit') {
      const code = i.fields.getTextInputValue('code').trim().toUpperCase();
      const caption = i.fields.getTextInputValue('caption');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.dispatcher.editPublishedPost(code, caption, i.user.id);
      await i.editReply({
        content: `✅ Post **${code}** diperbarui di **${res.updatedCount}** tujuan.${res.errors.length ? `\nError: ${res.errors.join('; ')}` : ''}`,
      });
      return true;
    }

    if (action === 'post_recall') {
      const code = i.fields.getTextInputValue('code').trim().toUpperCase();
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await this.deps.dispatcher.recallPublishedPost(code, i.user.id);
      await i.editReply({
        content: `🗑️ Post **${code}** ditarik/dihapus dari **${res.recalledCount}** tujuan.${res.errors.length ? `\nError: ${res.errors.join('; ')}` : ''}`,
      });
      return true;
    }

    if (action === 'sys_cfg') {
      const retDays = Math.max(1, Math.min(365, Number(i.fields.getTextInputValue('retention_days')) || 21));
      const maxVaultGb = Math.max(0.5, Number(i.fields.getTextInputValue('max_vault_gb')) || 10);
      const maxUploadMb = Math.max(1, Math.min(500, Number(i.fields.getTextInputValue('discord_max_upload_mb')) || 10));
      this.deps.repo.setConfig('retention_days', String(retDays));
      this.deps.repo.setConfig('max_vault_gb', String(maxVaultGb));
      this.deps.repo.setConfig('discord_max_upload_mb', String(maxUploadMb));
      this.deps.repo.addAuditLog(i.user.id, 'system.config', { retDays, maxVaultGb, maxUploadMb });
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await i.editReply(
        await this.buildSystemPayload(
          `⚙️ Config Vault diperbarui: Retensi=${retDays}hr, MaxVault=${maxVaultGb}GB, MaxUpload=${maxUploadMb}MB.`,
        ),
      );
      return true;
    }

    await i.reply({
      content: `⚠️ Form tidak dikenal (\`${i.customId}\`). Silakan ketik \`/hub\` lagi.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
}
