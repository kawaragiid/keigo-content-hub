import { ChannelType, SlashCommandBuilder } from 'discord.js';

export function buildSlashCommands() {
  const targetCmd = new SlashCommandBuilder()
    .setName('target')
    .setDescription('Kelola sumber target pemantauan (WA Channel, Instagram, TikTok)')
    .addSubcommand((sc) =>
      sc
        .setName('add')
        .setDescription('Tambah target baru dengan Seed Mode anti-flood')
        .addStringOption((o) =>
          o
            .setName('platform')
            .setDescription('Platform sumber')
            .setRequired(true)
            .addChoices(
              { name: 'WhatsApp Channel', value: 'wa' },
              { name: 'Instagram', value: 'instagram' },
              { name: 'TikTok', value: 'tiktok' },
            ),
        )
        .addStringOption((o) =>
          o.setName('identifier').setDescription('Username IG/TikTok atau JID/Link WA Channel').setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Alur lalu lintas default')
            .addChoices(
              { name: 'Moderation (masuk #admin-queue)', value: 'moderation' },
              { name: 'Auto-Publish (langsung kirim)', value: 'auto' },
            ),
        )
        .addStringOption((o) =>
          o
            .setName('seed_mode')
            .setDescription('Perilaku saat pertama kali ditambahkan')
            .addChoices(
              { name: 'cursor_only (hanya catat posisi terbaru, tidak spam konten lama)', value: 'cursor_only' },
              { name: 'archive_last_n (simpan N terakhir ke arsip saja)', value: 'archive_last_n' },
            ),
        )
        .addIntegerOption((o) => o.setName('interval_min').setDescription('Interval cek (menit, min 5)').setMinValue(5).setMaxValue(1440))
        .addBooleanOption((o) => o.setName('batch_stories').setDescription('Gabungkan IG Story per siklus cek (default: true)'))
        .addStringOption((o) => o.setName('display_name').setDescription('Nama tampilan sumber')),
    )
    .addSubcommand((sc) => sc.setName('list').setDescription('Daftar semua target yang dipantau'))
    .addSubcommand((sc) =>
      sc
        .setName('edit')
        .setDescription('Ubah mode, interval, atau status aktif target')
        .addIntegerOption((o) => o.setName('id').setDescription('Target ID').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Mode baru')
            .addChoices({ name: 'moderation', value: 'moderation' }, { name: 'auto', value: 'auto' }),
        )
        .addIntegerOption((o) => o.setName('interval_min').setDescription('Interval baru (menit)').setMinValue(5))
        .addBooleanOption((o) => o.setName('enabled').setDescription('Aktif/nonaktif'))
        .addBooleanOption((o) => o.setName('batch_stories').setDescription('Gabung IG Story per siklus cek')),
    )
    .addSubcommand((sc) =>
      sc
        .setName('remove')
        .setDescription('Hapus target (arsip lama tetap tersimpan)')
        .addIntegerOption((o) => o.setName('id').setDescription('Target ID').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('check-now')
        .setDescription('Paksa cek target tertentu sekarang juga')
        .addIntegerOption((o) => o.setName('id').setDescription('Target ID').setRequired(true)),
    );

  const destCmd = new SlashCommandBuilder()
    .setName('dest')
    .setDescription('Kelola plugin tujuan pengumuman (Discord Webhook & Outbound Webhook)')
    .addSubcommand((sc) =>
      sc
        .setName('add-discord')
        .setDescription('Daftarkan channel Discord tujuan & buat webhook otomatis')
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setDescription('Channel tujuan pengumuman')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addStringOption((o) => o.setName('name').setDescription('Nama unik tujuan').setRequired(true))
        .addStringOption((o) => o.setName('template').setDescription('Nama template opsional')),
    )
    .addSubcommand((sc) =>
      sc
        .setName('add-webhook')
        .setDescription('Daftarkan Outbound Push Webhook (Website/CMS/App lain)')
        .addStringOption((o) => o.setName('name').setDescription('Nama unik tujuan').setRequired(true))
        .addStringOption((o) => o.setName('url').setDescription('URL endpoint HTTPS/HTTP penerima').setRequired(true))
        .addStringOption((o) => o.setName('secret').setDescription('Secret HMAC-SHA256').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Format payload media')
            .addChoices(
              { name: 'multipart (JSON + file biner media langsung)', value: 'multipart' },
              { name: 'json (JSON payload murni)', value: 'json' },
            ),
        )
        .addStringOption((o) => o.setName('template').setDescription('Nama template opsional')),
    )
    .addSubcommand((sc) => sc.setName('list').setDescription('Daftar semua tujuan terdaftar'))
    .addSubcommand((sc) =>
      sc
        .setName('test')
        .setDescription('Uji kesehatan koneksi tujuan')
        .addIntegerOption((o) => o.setName('id').setDescription('Destination ID').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('remove')
        .setDescription('Hapus tujuan')
        .addIntegerOption((o) => o.setName('id').setDescription('Destination ID').setRequired(true)),
    );

  const templateCmd = new SlashCommandBuilder()
    .setName('template')
    .setDescription('Kelola template format pengumuman per tujuan')
    .addSubcommand((sc) =>
      sc
        .setName('set')
        .setDescription('Buat atau perbarui template format pesan')
        .addStringOption((o) => o.setName('name').setDescription('Nama template').setRequired(true))
        .addStringOption((o) => o.setName('header').setDescription('Teks header (opsional)'))
        .addStringOption((o) =>
          o.setName('body').setDescription('Format isi (placeholder: {{caption}}, {{source_name}}, {{archive_code}})'),
        )
        .addStringOption((o) => o.setName('footer').setDescription('Teks footer (opsional)'))
        .addBooleanOption((o) => o.setName('auto_thread').setDescription('Otomatis buat thread diskusi di Discord'))
        .addStringOption((o) => o.setName('reactions').setDescription('Emoji reaksi pisahkan koma (cth: 🔥,❤️)')),
    )
    .addSubcommand((sc) => sc.setName('list').setDescription('Daftar seluruh template'));

  const routeCmd = new SlashCommandBuilder()
    .setName('route')
    .setDescription('Atur routing lalu lintas dari target ke tujuan + filter keyword')
    .addSubcommand((sc) =>
      sc
        .setName('add')
        .setDescription('Buat aturan routing baru')
        .addIntegerOption((o) => o.setName('target_id').setDescription('Target ID').setRequired(true))
        .addIntegerOption((o) => o.setName('destination_id').setDescription('Destination ID').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('content_type')
            .setDescription('Filter tipe konten (* untuk semua)')
            .addChoices(
              { name: 'Semua (*)', value: '*' },
              { name: 'WA Message', value: 'wa_message' },
              { name: 'IG Feed', value: 'ig_feed' },
              { name: 'IG Carousel', value: 'ig_carousel' },
              { name: 'IG Reels', value: 'ig_reel' },
              { name: 'IG Story', value: 'ig_story' },
              { name: 'IG Story Batch', value: 'ig_story_batch' },
              { name: 'TikTok Video', value: 'tiktok_video' },
              { name: 'TikTok Slideshow', value: 'tiktok_slideshow' },
            ),
        )
        .addStringOption((o) =>
          o
            .setName('mode_override')
            .setDescription('Timpa mode default target')
            .addChoices({ name: 'auto', value: 'auto' }, { name: 'moderation', value: 'moderation' }),
        )
        .addStringOption((o) => o.setName('include_keywords').setDescription('Whitelist keyword pisah koma'))
        .addStringOption((o) => o.setName('exclude_keywords').setDescription('Blacklist keyword pisah koma'))
        .addRoleOption((o) => o.setName('mention_role').setDescription('Role yang di-mention otomatis')),
    )
    .addSubcommand((sc) => sc.setName('list').setDescription('Lihat semua aturan routing'))
    .addSubcommand((sc) =>
      sc
        .setName('remove')
        .setDescription('Hapus aturan routing')
        .addIntegerOption((o) => o.setName('id').setDescription('Rule ID').setRequired(true)),
    );

  const ingestCmd = new SlashCommandBuilder()
    .setName('ingest')
    .setDescription('Masukkan postingan IG/TikTok manual lewat URL ke sistem antrean & arsip')
    .addStringOption((o) => o.setName('url').setDescription('URL postingan Instagram atau TikTok').setRequired(true));

  const queueCmd = new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Kelola antrean moderasi & jadwal kirim (cadangan tombol interaktif)')
    .addSubcommand((sc) => sc.setName('list').setDescription('Daftar antrean moderasi aktif'))
    .addSubcommand((sc) =>
      sc
        .setName('approve')
        .setDescription('Teruskan item antrean berdasarkan Archive Code')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true))
        .addIntegerOption((o) => o.setName('destination_id').setDescription('Destination ID tujuan').setRequired(true))
        .addRoleOption((o) => o.setName('mention_role').setDescription('Role mention opsional')),
    )
    .addSubcommand((sc) =>
      sc
        .setName('reject')
        .setDescription('Tolak & arsipkan item antrean')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('unlock')
        .setDescription('Lepaskan lock moderator yang nyangkut pada item antrean')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true)),
    )
    .addSubcommand((sc) => sc.setName('schedule-list').setDescription('Daftar kiriman terjadwal'))
    .addSubcommand((sc) =>
      sc
        .setName('schedule-cancel')
        .setDescription('Batalkan kiriman terjadwal & kembalikan ke arsip')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true)),
    );

  const postCmd = new SlashCommandBuilder()
    .setName('post')
    .setDescription('Aksi pasca-terbit sinkron (Discord + Outbound Webhook)')
    .addSubcommand((sc) =>
      sc
        .setName('edit')
        .setDescription('Edit caption postingan yang sudah diterbitkan di semua tujuan')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true))
        .addStringOption((o) => o.setName('caption').setDescription('Caption baru').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('recall')
        .setDescription('Tarik & hapus pengumuman yang sudah terlanjur diterbitkan')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true)),
    );

  const archiveCmd = new SlashCommandBuilder()
    .setName('archive')
    .setDescription('Cari, lihat, dan reshare konten dari Media Vault mingguan')
    .addSubcommand((sc) =>
      sc
        .setName('search')
        .setDescription('Cari konten di arsip')
        .addStringOption((o) => o.setName('query').setDescription('Kata kunci caption/author/code'))
        .addStringOption((o) =>
          o
            .setName('platform')
            .setDescription('Filter platform')
            .addChoices(
              { name: 'WA', value: 'wa' },
              { name: 'Instagram', value: 'instagram' },
              { name: 'TikTok', value: 'tiktok' },
            ),
        )
        .addIntegerOption((o) => o.setName('days').setDescription('Rentang hari terakhir').setMinValue(1).setMaxValue(90)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('view')
        .setDescription('Lihat detail arsip dan status file media')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('reshare')
        .setDescription('Kirim ulang konten arsip ke tujuan tertentu')
        .addStringOption((o) => o.setName('archive_code').setDescription('Mis. ARC-0001').setRequired(true))
        .addIntegerOption((o) => o.setName('destination_id').setDescription('Destination ID tujuan').setRequired(true))
        .addStringOption((o) => o.setName('caption').setDescription('Override caption opsional'))
        .addRoleOption((o) => o.setName('mention_role').setDescription('Role mention opsional')),
    );

  const digestCmd = new SlashCommandBuilder()
    .setName('digest')
    .setDescription('Buat atau jadwalkan pengumuman rekap/digest')
    .addSubcommand((sc) =>
      sc
        .setName('create')
        .setDescription('Gabungkan beberapa Archive Code menjadi 1 pengumuman rekap')
        .addStringOption((o) => o.setName('title').setDescription('Judul rekap').setRequired(true))
        .addStringOption((o) =>
          o.setName('codes').setDescription('Daftar Archive Code pisah koma (cth: ARC-0001,ARC-0002)').setRequired(true),
        )
        .addIntegerOption((o) => o.setName('destination_id').setDescription('Destination ID tujuan').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('schedule')
        .setDescription('Jadwalkan auto-digest berkala')
        .addStringOption((o) => o.setName('name').setDescription('Nama jadwal').setRequired(true))
        .addIntegerOption((o) => o.setName('interval_minutes').setDescription('Interval menit (mis. 1440 = harian)').setRequired(true).setMinValue(60))
        .addIntegerOption((o) => o.setName('destination_id').setDescription('Destination ID tujuan').setRequired(true)),
    );

  const accountCmd = new SlashCommandBuilder()
    .setName('account')
    .setDescription('Kelola pool akun tumbal IG terenkripsi & pairing WA Baileys')
    .addSubcommand((sc) => sc.setName('ig-add').setDescription('Buka Modal Privat untuk tambah/update session akun tumbal IG'))
    .addSubcommand((sc) => sc.setName('ig-status').setDescription('Lihat kesehatan & kuota pool akun tumbal IG'))
    .addSubcommand((sc) =>
      sc
        .setName('ig-toggle')
        .setDescription('Aktifkan / nonaktifkan / reset cooldown akun tumbal IG')
        .addIntegerOption((o) => o.setName('id').setDescription('Burner ID').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('status')
            .setDescription('Status baru')
            .setRequired(true)
            .addChoices({ name: 'active', value: 'active' }, { name: 'disabled', value: 'disabled' }),
        ),
    )
    .addSubcommand((sc) =>
      sc
        .setName('wa-pair')
        .setDescription('Minta Pairing Code 8 digit WA Baileys (dikirim privat)')
        .addStringOption((o) => o.setName('phone').setDescription('Nomor HP format internasional, cth: 628123456789').setRequired(true)),
    );

  const systemCmd = new SlashCommandBuilder()
    .setName('system')
    .setDescription('Status sistem, jeda platform, retensi vault, & Dead-Letter Queue')
    .addSubcommand((sc) => sc.setName('status').setDescription('Lihat status hub, worker, WA, dan disk vault'))
    .addSubcommand((sc) =>
      sc
        .setName('pause')
        .setDescription('Jeda scraping')
        .addStringOption((o) =>
          o
            .setName('scope')
            .setDescription('Cakupan jeda')
            .setRequired(true)
            .addChoices(
              { name: 'Semua', value: 'all' },
              { name: 'WhatsApp', value: 'wa' },
              { name: 'Instagram', value: 'instagram' },
              { name: 'TikTok', value: 'tiktok' },
            ),
        ),
    )
    .addSubcommand((sc) =>
      sc
        .setName('resume')
        .setDescription('Lanjutkan scraping')
        .addStringOption((o) =>
          o
            .setName('scope')
            .setDescription('Cakupan lanjut')
            .setRequired(true)
            .addChoices(
              { name: 'Semua', value: 'all' },
              { name: 'WhatsApp', value: 'wa' },
              { name: 'Instagram', value: 'instagram' },
              { name: 'TikTok', value: 'tiktok' },
            ),
        ),
    )
    .addSubcommand((sc) =>
      sc
        .setName('config')
        .setDescription('Ubah retensi arsip, kuota disk vault, atau batas upload Discord')
        .addIntegerOption((o) => o.setName('retention_days').setDescription('Hari retensi arsip').setMinValue(1).setMaxValue(365))
        .addNumberOption((o) => o.setName('max_vault_gb').setDescription('Batas maksimal ukuran Media Vault (GB)').setMinValue(0.5))
        .addNumberOption((o) => o.setName('discord_max_upload_mb').setDescription('Batas ukuran file Discord (10/50/100 MB)').setMinValue(1).setMaxValue(500)),
    )
    .addSubcommand((sc) =>
      sc
        .setName('dlq-retry')
        .setDescription('Ulangi manual DLQ job yang gagal')
        .addIntegerOption((o) => o.setName('job_id').setDescription('DLQ Job ID').setRequired(true)),
    );

  const hubCmd = new SlashCommandBuilder()
    .setName('hub')
    .setDescription('🎛️ Buka Panel Kontrol Interaktif 1-Klik (tanpa hafal perintah)');

  const gameCmd = new SlashCommandBuilder()
    .setName('game')
    .setDescription('⛩️ Main Kawaragi Arcade & JP-RPG (Omikuji, Quiz JP, Shiritori, Yokai RPG)');

  return [
    hubCmd,
    gameCmd,
    targetCmd,
    destCmd,
    templateCmd,
    routeCmd,
    ingestCmd,
    queueCmd,
    postCmd,
    archiveCmd,
    digestCmd,
    accountCmd,
    systemCmd,
  ].map((c) => c.toJSON());
}
