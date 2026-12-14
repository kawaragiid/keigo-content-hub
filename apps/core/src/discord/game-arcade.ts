import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { AppConfig } from '../config.js';
import type { ActiveBattleState, GamePlayerRecord, HubRepository } from '../db/repositories.js';

export interface GameArcadeDeps {
  config: AppConfig;
  repo: HubRepository;
  now?: () => Date;
  random?: () => number;
}

interface OmikujiTier {
  name: string;
  kanji: string;
  yen: number;
  xp: number;
  note: string;
  color: number;
}

const OMIKUJI_TIERS: OmikujiTier[] = [
  { name: 'Daikichi', kanji: '大吉', yen: 320, xp: 45, note: 'Keberuntungan puncak! Hari ini semua urusanmu mengalir secerah langit Tokyo.', color: 0xf59e0b },
  { name: 'Chukichi', kanji: '中吉', yen: 230, xp: 30, note: 'Keberuntungan mantap! Momen kecil hari ini bisa membawa kejutan manis.', color: 0x10b981 },
  { name: 'Shokichi', kanji: '小吉', yen: 180, xp: 24, note: 'Keberuntungan hangat. Pelan tapi pasti, langkahmu menuju arah yang tepat.', color: 0x3b82f6 },
  { name: 'Kichi', kanji: '吉', yen: 150, xp: 20, note: 'Hari yang damai dan stabil. Cocok untuk santai sambil nonton dorama favorit.', color: 0x6366f1 },
  { name: 'Suekichi', kanji: '末吉', yen: 130, xp: 18, note: 'Keberuntungan datang di penghujung hari — sabar sedikit lagi ya!', color: 0x8b5cf6 },
  { name: 'Kyo', kanji: '凶', yen: 120, xp: 25, note: 'Ikat kertas ini di ranting kuil untuk membuang sial! Bonus ¥120 penyemangat dari Kawaragi.', color: 0xef4444 },
];

interface GachaPoolItem {
  label: string;
  rarity: 'R' | 'SR' | 'SSR';
  weight: number;
}

const GACHA_POOL: GachaPoolItem[] = [
  { label: '🐳 Omamori Paus Soya [SSR]', rarity: 'SSR', weight: 6 },
  { label: '🐣 Jimat Anak Ayam Hinata [SSR]', rarity: 'SSR', weight: 6 },
  { label: '🎬 Tiket Emas Film Monster [SSR]', rarity: 'SSR', weight: 5 },
  { label: '⛩️ Miniatur Torii Kyoto [SSR]', rarity: 'SSR', weight: 5 },
  { label: '🦊 Topeng Kitsune Api [SR]', rarity: 'SR', weight: 14 },
  { label: '🌸 Bros Kelopak Sakura [SR]', rarity: 'SR', weight: 14 },
  { label: '⚔️ Gantungan Katana Mini [SR]', rarity: 'SR', weight: 12 },
  { label: '🍵 Chasen Matcha Uji [R]', rarity: 'R', weight: 19 },
  { label: '🏮 Lentera Matsuri Malam [R]', rarity: 'R', weight: 19 },
];

export interface QuizQuestion {
  category: string;
  question: string;
  choices: [string, string, string, string];
  answerIdx: number;
  explanation: string;
}

export const QUIZ_BANK: QuizQuestion[] = [
  {
    category: 'Bahasa Jepang',
    question: 'Apa arti kata **"Arigatou gozaimasu" (ありがとうございます)**?',
    choices: ['Selamat pagi', 'Terima kasih banyak', 'Sampai jumpa', 'Permisi'],
    answerIdx: 1,
    explanation: '"Arigatou gozaimasu" adalah ungkapan terima kasih yang sopan dalam bahasa Jepang.',
  },
  {
    category: 'Bahasa Jepang',
    question: 'Huruf Hiragana **「さくら」** dibaca sebagai…',
    choices: ['Samurai', 'Sashimi', 'Sakura', 'Sora'],
    answerIdx: 2,
    explanation: 'さ (sa) + く (ku) + ら (ra) = Sakura (bunga sakura).',
  },
  {
    category: 'Film & Dorama',
    question: 'Siapa sutradara film Jepang terkenal **"Monster" (Kaibutsu, 2023)** yang dibintangi Soya Kurokawa & Hinata Hiiragi?',
    choices: ['Makoto Shinkai', 'Hirokazu Kore-eda', 'Hayao Miyazaki', 'Ryusuke Hamaguchi'],
    answerIdx: 1,
    explanation: 'Film *Monster* (2023) disutradarai Hirokazu Kore-eda dan menang Best Screenplay di Festival Film Cannes.',
  },
  {
    category: 'Film & Dorama',
    question: 'Dalam film **"Monster" (2023)**, nama karakter yang diperankan oleh Soya Kurokawa dan Hinata Hiiragi adalah…',
    choices: ['Minato & Yori', 'Taki & Mitsuha', 'Haru & Ren', 'Kaito & Sora'],
    answerIdx: 0,
    explanation: 'Soya Kurokawa berperan sebagai Minato Mugino dan Hinata Hiiragi sebagai Yori Hoshikawa.',
  },
  {
    category: 'Budaya Jepang',
    question: 'Gerbang merah ikonik yang menandai pintu masuk kuil Shinto disebut…',
    choices: ['Tatami', 'Torii', 'Kotatsu', 'Shoji'],
    answerIdx: 1,
    explanation: 'Torii (鳥居) adalah gerbang tradisional di pintu masuk kuil Shinto.',
  },
  {
    category: 'Bahasa Jepang',
    question: 'Kata **「おはよう」(Ohayou)** digunakan untuk menyapa pada waktu…',
    choices: ['Pagi hari', 'Siang hari', 'Malam hari', 'Sebelum tidur'],
    answerIdx: 0,
    explanation: '"Ohayou" / "Ohayou gozaimasu" berarti selamat pagi.',
  },
  {
    category: 'Budaya Jepang',
    question: 'Jimat kain kecil yang biasa dibeli di kuil Jepang untuk doa kesehatan atau keberuntungan disebut…',
    choices: ['Omikuji', 'Omamori', 'Origami', 'Onigiri'],
    answerIdx: 1,
    explanation: 'Omamori (お守り) adalah jimat pelindung, sedangkan Omikuji adalah kertas ramalan.',
  },
  {
    category: 'Bahasa Jepang',
    question: 'Apa arti **「がんばって！」(Ganbatte!)** dalam percakapan sehari-hari?',
    choices: ['Hati-hati di jalan', 'Semangat / Berjuanglah!', 'Selamat makan', 'Aku lapar'],
    answerIdx: 1,
    explanation: '"Ganbatte!" digunakan untuk menyemangati seseorang.',
  },
  {
    category: 'Kuliner Jepang',
    question: 'Ucapan sopan sebelum mulai makan di Jepang adalah…',
    choices: ['Gochisousama', 'Itadakimasu', 'Otsukaresama', 'Tadaima'],
    answerIdx: 1,
    explanation: '"Itadakimasu" diucapkan sebelum makan; "Gochisousama" setelah selesai makan.',
  },
  {
    category: 'Bahasa Jepang',
    question: 'Kanji **「月」** memiliki arti…',
    choices: ['Matahari / Hari', 'Api', 'Bulan', 'Gunung'],
    answerIdx: 2,
    explanation: '月 (tsuki / getsu) berarti bulan.',
  },
  {
    category: 'Budaya Jepang',
    question: 'Tradisi menikmati mekarnya bunga sakura di musim semi disebut…',
    choices: ['Hanami', 'Hanabi', 'Matsuri', 'Onsen'],
    answerIdx: 0,
    explanation: 'Hanami (花見) berarti melihat bunga; Hanabi (花火) berarti kembang api.',
  },
  {
    category: 'Bahasa Jepang',
    question: 'Dalam permainan **Shiritori**, pemain langsung kalah jika menyebut kata yang berakhiran huruf…',
    choices: ['A (あ)', 'I (い)', 'N (ん)', 'O (お)'],
    answerIdx: 2,
    explanation: 'Tidak ada kata baku bahasa Jepang yang diawali huruf ん (n), sehingga kata berakhiran -n membuat pemain kalah!',
  },
];

export interface ShiritoriRound {
  promptWord: string;
  kana: string;
  meaning: string;
  nextSyllable: string;
  choices: [string, string, string, string];
  correctIdx: number;
  trapHint: string;
}

export const SHIRITORI_ROUNDS: ShiritoriRound[] = [
  {
    promptWord: 'Sakura',
    kana: 'さくら',
    meaning: 'Bunga Sakura',
    nextSyllable: 'ra',
    choices: ['Rakugo (落語)', 'Ramen (ラーメン)', 'Neko (ねこ)', 'Sora (そら)'],
    correctIdx: 0,
    trapHint: 'Ramen berakhir dengan "-n" (kalah di Shiritori!), jadi Rakugo adalah jawaban sah!',
  },
  {
    promptWord: 'Kitsune',
    kana: 'きつね',
    meaning: 'Rubah',
    nextSyllable: 'ne',
    choices: ['Neko (ねこ)', 'Natto (なっとう)', 'Kaze (かぜ)', 'Inu (いぬ)'],
    correctIdx: 0,
    trapHint: 'Kitsune berakhiran "ne" → dilanjutkan Neko (ねこ)!',
  },
  {
    promptWord: 'Tsuki',
    kana: 'つき',
    meaning: 'Bulan',
    nextSyllable: 'ki',
    choices: ['Kumo (くも)', 'Kimono (きもの)', 'Kirin (きりん)', 'Hana (はな)'],
    correctIdx: 1,
    trapHint: 'Kirin berakhiran "-n" (jebakan!), jadi Kimono (きもの) yang benar!',
  },
  {
    promptWord: 'Matsuri',
    kana: 'まつり',
    meaning: 'Festival',
    nextSyllable: 'ri',
    choices: ['Ringo (りんご)', 'Sake (さけ)', 'Kawa (かわ)', 'Yuki (ゆき)'],
    correctIdx: 0,
    trapHint: 'Matsuri berakhiran "ri" → dilanjutkan Ringo (apel)!',
  },
  {
    promptWord: 'Hoshi',
    kana: 'ほし',
    meaning: 'Bintang',
    nextSyllable: 'shi',
    choices: ['Shinkansen (しんかんせん)', 'Shima (しま)', 'Hana (はな)', 'Umi (うみ)'],
    correctIdx: 1,
    trapHint: 'Shinkansen berakhir "-n" (kalah!), jadi Shima (pulau) adalah langkah sah!',
  },
  {
    promptWord: 'Tamago',
    kana: 'たまご',
    meaning: 'Telur',
    nextSyllable: 'go',
    choices: ['Gohan (ごはん)', 'Gorira (ゴリラ)', 'Koi (こい)', 'Mori (もり)'],
    correctIdx: 1,
    trapHint: 'Gohan berakhir "-n" (jebakan Shiritori!), jadi Gorira yang tepat!',
  },
  {
    promptWord: 'Kawa',
    kana: 'かわ',
    meaning: 'Sungai',
    nextSyllable: 'wa',
    choices: ['Wasabi (わさび)', 'Wani (わに)', 'Kaze (かぜ)', 'Yama (やま)'],
    correctIdx: 0,
    trapHint: 'Kawa berakhir "wa" → Wasabi (わさび) cocok!',
  },
  {
    promptWord: 'Natsu',
    kana: 'なつ',
    meaning: 'Musim Panas',
    nextSyllable: 'tsu',
    choices: ['Tsukue (つくえ)', 'Tora (とら)', 'Sora (そら)', 'Mizu (みず)'],
    correctIdx: 0,
    trapHint: 'Natsu berakhir "tsu" → dilanjutkan Tsukue (meja)!',
  },
];

interface RpgEnemyTemplate {
  name: string;
  emoji: string;
  minLevel: number;
  baseHp: number;
  baseAtk: number;
  baseDef: number;
  baseYen: number;
  baseXp: number;
  isBoss?: boolean;
}

const RPG_ENEMIES: RpgEnemyTemplate[] = [
  { name: 'Tanuki Nakal', emoji: '🦝', minLevel: 1, baseHp: 46, baseAtk: 10, baseDef: 3, baseYen: 48, baseXp: 30 },
  { name: 'Kodama Hutan', emoji: '🌿', minLevel: 1, baseHp: 52, baseAtk: 11, baseDef: 4, baseYen: 55, baseXp: 34 },
  { name: 'Kitsune Api', emoji: '🦊', minLevel: 2, baseHp: 70, baseAtk: 15, baseDef: 5, baseYen: 75, baseXp: 46 },
  { name: 'Kappa Sungai', emoji: '🥒', minLevel: 2, baseHp: 78, baseAtk: 14, baseDef: 7, baseYen: 82, baseXp: 50 },
  { name: 'Tengu Gunung', emoji: '👺', minLevel: 3, baseHp: 102, baseAtk: 20, baseDef: 8, baseYen: 115, baseXp: 68 },
  { name: 'Oni Gerbang Merah', emoji: '👹', minLevel: 4, baseHp: 132, baseAtk: 24, baseDef: 10, baseYen: 150, baseXp: 88 },
  { name: 'Orochi Kuil Kawaragi [BOSS]', emoji: '🐉', minLevel: 5, baseHp: 185, baseAtk: 30, baseDef: 13, baseYen: 260, baseXp: 150, isBoss: true },
];

export interface ShopItem {
  id: string;
  shortLabel: string;
  name: string;
  price: number;
  desc: string;
  kind: 'potion' | 'rest' | 'weapon' | 'armor';
  atkBonus?: number;
  defBonus?: number;
  hpBonus?: number;
}

export const SHOP_ITEMS: ShopItem[] = [
  { id: 'ramen', shortLabel: '🍜 Ramen', name: '🍜 Ramen Hangat (+1 Potion)', price: 60, desc: 'Pulihkan 55% HP saat bertarung', kind: 'potion' },
  { id: 'rest', shortLabel: '♨️ Onsen', name: '♨️ Onsen Pemulihan (Full HP)', price: 40, desc: 'Pulihkan HP sampai 100%', kind: 'rest' },
  { id: 'wakizashi', shortLabel: '🗡️ Wakizashi', name: '🗡️ Wakizashi Kuil', price: 250, desc: 'Senjata baru (ATK +8)', kind: 'weapon', atkBonus: 8 },
  { id: 'katana', shortLabel: '⚔️ Katana', name: '⚔️ Katana Kawaragi', price: 650, desc: 'Senjata langka (ATK +18)', kind: 'weapon', atkBonus: 18 },
  { id: 'masamune', shortLabel: '🌟 Masamune', name: '🌟 Masamune Legendaris', price: 1500, desc: 'Senjata puncak (ATK +32)', kind: 'weapon', atkBonus: 32 },
  { id: 'haori', shortLabel: '👘 Haori', name: '👘 Haori Penjaga', price: 300, desc: 'Zirah baru (DEF +6, MaxHP +25)', kind: 'armor', defBonus: 6, hpBonus: 25 },
  { id: 'yoroi', shortLabel: '🛡️ Yoroi', name: '🛡️ Yoroi Samurai', price: 900, desc: 'Zirah elite (DEF +15, MaxHP +60)', kind: 'armor', defBonus: 15, hpBonus: 60 },
];

export function xpNeededForLevel(level: number): number {
  return Math.max(1, level) * 80;
}

function getWibDateString(date: Date): string {
  const wib = new Date(date.getTime() + 7 * 3600_000);
  return wib.toISOString().slice(0, 10);
}

function getYesterdayWibDateString(date: Date): string {
  const prev = new Date(date.getTime() - 24 * 3600_000);
  return getWibDateString(prev);
}

function makeBar(current: number, max: number, slots = 10): string {
  const safeMax = Math.max(1, max);
  const ratio = Math.max(0, Math.min(1, current / safeMax));
  const filled = Math.round(ratio * slots);
  return '█'.repeat(filled) + '░'.repeat(slots - filled);
}

function applyXpAndLevelUp(player: GamePlayerRecord, gainedXp: number): number {
  player.xp += Math.max(0, Math.floor(gainedXp));
  let levelsGained = 0;
  while (player.xp >= xpNeededForLevel(player.level)) {
    player.xp -= xpNeededForLevel(player.level);
    player.level += 1;
    player.maxHp += 18;
    player.atk += 4;
    player.def += 2;
    player.hp = player.maxHp;
    levelsGained += 1;
  }
  return levelsGained;
}

export class GameArcadeController {
  private readonly nowFn: () => Date;
  private readonly randFn: () => number;

  constructor(private readonly deps: GameArcadeDeps) {
    this.nowFn = deps.now ?? (() => new Date());
    this.randFn = deps.random ?? (() => Math.random());
  }

  private pickRandom<T>(arr: readonly T[]): T {
    const idx = Math.min(arr.length - 1, Math.floor(this.randFn() * arr.length));
    return arr[idx]!;
  }

  private pickGacha(): GachaPoolItem {
    const totalWeight = GACHA_POOL.reduce((acc, item) => acc + item.weight, 0);
    let roll = this.randFn() * totalWeight;
    for (const item of GACHA_POOL) {
      roll -= item.weight;
      if (roll <= 0) return item;
    }
    return GACHA_POOL[GACHA_POOL.length - 1]!;
  }

  private isBlockedAdminChannel(channelId: string): boolean {
    const adminChannels = new Set(
      [
        this.deps.config.ADMIN_CONTROL_CHANNEL_ID,
        this.deps.config.ADMIN_QUEUE_CHANNEL_ID,
        this.deps.config.ADMIN_LOGS_CHANNEL_ID,
      ].filter(Boolean),
    );
    return adminChannels.has(channelId);
  }

  async handleSlashGame(i: ChatInputCommandInteraction): Promise<void> {
    if (this.isBlockedAdminChannel(i.channelId)) {
      await i.reply({
        content: '🕹️ `/game` hanya bisa dimainkan di channel komunitas seperti **#🕹️・kawaragi-arcade** atau **#⚔️・jp-rpg** (bukan di ruang Bot Admin).',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const player = this.deps.repo.getOrCreateGamePlayer(i.user.id, i.user.username);
    await i.reply(this.buildHomePayload(player));
  }

  async handleButton(i: ButtonInteraction): Promise<boolean> {
    if (!i.customId.startsWith('game:')) return false;

    const parts = i.customId.split(':');
    const ownerId = parts[1] ?? '';
    const action = parts[2] ?? '';
    const arg1 = parts[3] ?? '';
    const arg2 = parts[4] ?? '';

    if (ownerId !== i.user.id) {
      await i.reply({
        content: '🎮 Ini panel game milik member lain! Ketik **`/game`** untuk membuka panel petualanganmu sendiri.',
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const player = this.deps.repo.getOrCreateGamePlayer(i.user.id, i.user.username);

    switch (action) {
      case 'home':
        await i.update(this.buildHomePayload(player));
        return true;

      case 'daily':
        await i.update(this.handleOmikujiDaily(player));
        return true;

      case 'quiz':
        await i.update(this.buildQuizPayload(player));
        return true;

      case 'quiz_ans':
        await i.update(this.handleQuizAnswer(player, Number(arg1), Number(arg2)));
        return true;

      case 'shiritori':
        await i.update(this.buildShiritoriPayload(player));
        return true;

      case 'shiri_ans':
        await i.update(this.handleShiritoriAnswer(player, Number(arg1), Number(arg2)));
        return true;

      case 'rpg':
        await i.update(this.buildRpgHubPayload(player));
        return true;

      case 'rpg_explore':
        await i.update(this.handleRpgExplore(player));
        return true;

      case 'rpg_act':
        await i.update(this.handleRpgBattleAction(player, arg1));
        return true;

      case 'rpg_shop':
        await i.update(this.buildRpgShopPayload(player));
        return true;

      case 'rpg_buy':
        await i.update(this.handleRpgBuy(player, arg1));
        return true;

      case 'profile':
        await i.update(this.buildProfilePayload(player));
        return true;

      case 'lb': {
        const sortBy = arg1 === 'yen' || arg1 === 'quiz' ? arg1 : 'level';
        await i.update(this.buildLeaderboardPayload(player, sortBy));
        return true;
      }

      default:
        await i.reply({
          content: '⚠️ Tombol game tidak dikenali. Ketik `/game` untuk memuat ulang.',
          flags: MessageFlags.Ephemeral,
        });
        return true;
    }
  }

  private buildHomePayload(player: GamePlayerRecord) {
    const today = getWibDateString(this.nowFn());
    const dailyReady = player.lastDailyDate !== today;
    const embed = new EmbedBuilder()
      .setTitle('⛩️ Kawaragi Arcade & JP-RPG')
      .setColor(0xf59e0b)
      .setDescription(
        `Halo **${player.username}**! Pilih mini-game Jepang di bawah ini:\n\n` +
        `• **Level RPG:** \`Lv.${player.level}\` (XP \`${player.xp}/${xpNeededForLevel(player.level)}\`)\n` +
        `• **Saldo:** \`¥${player.yen.toLocaleString('id-ID')}\` • **HP:** \`${player.hp}/${player.maxHp}\`\n` +
        `• **Omikuji Harian:** ${dailyReady ? '🟢 Siap ditarik!' : `✅ Sudah diklaim hari ini (Streak ${player.streak} hari)`}` +
        (player.activeBattle ? `\n• **⚔️ Pertarungan Aktif:** Sedang melawan ${player.activeBattle.enemyEmoji} **${player.activeBattle.enemyName}**!` : ''),
      )
      .setFooter({ text: 'KAWARAGI GROUP • Soya 🐳 × Hinata 🐣 Arcade' });

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:daily`)
        .setLabel('⛩️ Omikuji & Gacha')
        .setStyle(dailyReady ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:quiz`)
        .setLabel('🧠 Quiz JP & Dorama')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:shiritori`)
        .setLabel('🔤 Shiritori JP')
        .setStyle(ButtonStyle.Primary),
    );

    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:rpg`)
        .setLabel(player.activeBattle ? '⚔️ Lanjut Battle RPG' : '⚔️ Kawaragi JP-RPG')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:profile`)
        .setLabel('🎒 Profil & Koleksi')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:lb:level`)
        .setLabel('🏆 Leaderboard')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row1, row2] };
  }

  private handleOmikujiDaily(player: GamePlayerRecord) {
    const now = this.nowFn();
    const today = getWibDateString(now);
    const yesterday = getYesterdayWibDateString(now);

    if (player.lastDailyDate === today) {
      const embed = new EmbedBuilder()
        .setTitle('⛩️ Omikuji Hari Ini Sudah Ditarik')
        .setColor(0x64748b)
        .setDescription(
          `Kamu sudah menarik Omikuji hari ini, **${player.username}**!\n` +
          `• **Streak Harian:** \`${player.streak} hari\`\n` +
          `• **Saldo Yen:** \`¥${player.yen.toLocaleString('id-ID')}\`\n` +
          `• **Koleksi Gacha:** \`${player.gachaItems.length}\` item\n\n` +
          `*Kembali lagi besok (reset pukul 00:00 WIB) untuk melanjutkan streak!*`,
        );
      return { embeds: [embed], components: [this.backHomeRow(player.userId)] };
    }

    const tier = this.pickRandom(OMIKUJI_TIERS);
    const pull = this.pickGacha();
    player.streak = player.lastDailyDate === yesterday ? player.streak + 1 : 1;
    player.lastDailyDate = today;

    const streakBonus = Math.min(200, (player.streak - 1) * 25);
    const totalYen = tier.yen + streakBonus;
    player.yen += totalYen;
    const isNewItem = !player.gachaItems.includes(pull.label);
    if (isNewItem) {
      player.gachaItems.push(pull.label);
    } else {
      player.yen += 40; // bonus duplikat
    }
    const lvlUp = applyXpAndLevelUp(player, tier.xp);
    this.deps.repo.saveGamePlayer(player);

    const embed = new EmbedBuilder()
      .setTitle(`⛩️ Omikuji Kuil Kawaragi — ${tier.name} (${tier.kanji})`)
      .setColor(tier.color)
      .setDescription(
        `> *${tier.note}*\n\n` +
        `**Hadiah Harian:**\n` +
        `• **Yen:** \`+¥${totalYen}\`${streakBonus > 0 ? ` (termasuk bonus streak \`+¥${streakBonus}\`)` : ''}\n` +
        `• **XP:** \`+${tier.xp} XP\`${lvlUp > 0 ? ` 🎉 **NAIK LEVEL → Lv.${player.level}!**` : ''}\n` +
        `• **Streak:** \`${player.streak} hari berturut-turut\`\n\n` +
        `**🎁 Gacha Omamori:**\n` +
        `• Kamu mendapat: **${pull.label}** ${isNewItem ? '*(✨ KOLEKSI BARU!)*' : '*(Duplikat → dikonversi +¥40)*'}\n` +
        `• Total saldo sekarang: \`¥${player.yen.toLocaleString('id-ID')}\``,
      );

    return {
      embeds: [embed],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`game:${player.userId}:profile`).setLabel('🎒 Lihat Koleksi').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`game:${player.userId}:home`).setLabel('⬅️ Menu /game').setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }

  private buildQuizPayload(player: GamePlayerRecord) {
    const qIdx = Math.min(QUIZ_BANK.length - 1, Math.floor(this.randFn() * QUIZ_BANK.length));
    const q = QUIZ_BANK[qIdx]!;
    const labels = ['A', 'B', 'C', 'D'] as const;

    const embed = new EmbedBuilder()
      .setTitle(`🧠 Quiz JP & Dorama — ${q.category}`)
      .setColor(0x3b82f6)
      .setDescription(
        `${q.question}\n\n` +
        q.choices.map((c, idx) => `**${labels[idx]}.** ${c}`).join('\n') +
        `\n\n*Skor Quiz kamu saat ini: \`${player.quizScore}\` • Jawab benar: \`+¥45 & +15 XP\`*`,
      );

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      labels.map((lbl, idx) =>
        new ButtonBuilder()
          .setCustomId(`game:${player.userId}:quiz_ans:${qIdx}:${idx}`)
          .setLabel(`${lbl}. ${q.choices[idx]!.slice(0, 32)}`)
          .setStyle(ButtonStyle.Primary),
      ),
    );

    return { embeds: [embed], components: [row1, this.backHomeRow(player.userId)] };
  }

  private handleQuizAnswer(player: GamePlayerRecord, qIdx: number, choiceIdx: number) {
    const q = QUIZ_BANK[qIdx] ?? QUIZ_BANK[0]!;
    const correct = choiceIdx === q.answerIdx;

    let extraNote = '';
    if (correct) {
      player.quizScore += 1;
      player.yen += 45;
      const lvlUp = applyXpAndLevelUp(player, 15);
      this.deps.repo.saveGamePlayer(player);
      extraNote = `\n\n🎁 **Hadiah:** \`+¥45\` • \`+15 XP\` • Skor Quiz: \`${player.quizScore}\`${lvlUp > 0 ? ` • 🎉 **NAIK LEVEL → Lv.${player.level}!**` : ''}`;
    }

    const embed = new EmbedBuilder()
      .setTitle(correct ? '✅ Benar! Sugoi! (すごい!)' : '❌ Kurang Tepat!')
      .setColor(correct ? 0x22c55e : 0xef4444)
      .setDescription(
        `**Pertanyaan:** ${q.question}\n` +
        `**Jawaban Benar:** **${q.choices[q.answerIdx]}**\n\n` +
        `💡 *${q.explanation}*` +
        extraNote,
      );

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`game:${player.userId}:quiz`).setLabel('➡️ Soal Berikutnya').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`game:${player.userId}:home`).setLabel('⬅️ Menu /game').setStyle(ButtonStyle.Secondary),
    );
    return { embeds: [embed], components: [row] };
  }

  private buildShiritoriPayload(player: GamePlayerRecord) {
    const rIdx = Math.min(SHIRITORI_ROUNDS.length - 1, Math.floor(this.randFn() * SHIRITORI_ROUNDS.length));
    const r = SHIRITORI_ROUNDS[rIdx]!;

    const embed = new EmbedBuilder()
      .setTitle('🔤 Shiritori JP (しりとり)')
      .setColor(0x06b6d4)
      .setDescription(
        `Kata saat ini: **${r.promptWord}** (${r.kana} — *${r.meaning}*)\n` +
        `Suku kata terakhir: **\`${r.nextSyllable.toUpperCase()}\`**\n\n` +
        `Pilih kata bahasa Jepang yang menyambung dari **\`${r.nextSyllable}\`** dan **TIDAK berakhiran \`-n\`**!\n` +
        `*Streak Shiritori kamu: \`${player.shiritoriStreak}\` • Hadiah benar: \`+¥40 & +12 XP\`*`,
      );

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      r.choices.map((choice, idx) =>
        new ButtonBuilder()
          .setCustomId(`game:${player.userId}:shiri_ans:${rIdx}:${idx}`)
          .setLabel(choice.slice(0, 40))
          .setStyle(ButtonStyle.Primary),
      ),
    );

    return { embeds: [embed], components: [row1, this.backHomeRow(player.userId)] };
  }

  private handleShiritoriAnswer(player: GamePlayerRecord, rIdx: number, choiceIdx: number) {
    const r = SHIRITORI_ROUNDS[rIdx] ?? SHIRITORI_ROUNDS[0]!;
    const correct = choiceIdx === r.correctIdx;

    let extra = '';
    if (correct) {
      player.shiritoriStreak += 1;
      player.yen += 40;
      const lvlUp = applyXpAndLevelUp(player, 12);
      this.deps.repo.saveGamePlayer(player);
      extra = `\n\n🎁 **Hadiah:** \`+¥40\` • \`+12 XP\` • Streak: \`${player.shiritoriStreak}\`${lvlUp > 0 ? ` • 🎉 **NAIK LEVEL → Lv.${player.level}!**` : ''}`;
    } else {
      player.shiritoriStreak = 0;
      this.deps.repo.saveGamePlayer(player);
      extra = '\n\n*Streak Shiritori di-reset ke 0. Coba lagi di ronde berikutnya!*';
    }

    const embed = new EmbedBuilder()
      .setTitle(correct ? '✅ Sambungan Sempurna!' : '💥 Ups! Kena Jebakan Shiritori!')
      .setColor(correct ? 0x22c55e : 0xef4444)
      .setDescription(
        `Kata sebelumnya: **${r.promptWord}** → Jawaban sah: **${r.choices[r.correctIdx]}**\n\n` +
        `💡 *${r.trapHint}*` +
        extra,
      );

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`game:${player.userId}:shiritori`).setLabel('➡️ Ronde Berikutnya').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`game:${player.userId}:home`).setLabel('⬅️ Menu /game').setStyle(ButtonStyle.Secondary),
    );
    return { embeds: [embed], components: [row] };
  }

  private buildRpgHubPayload(player: GamePlayerRecord, notice?: string) {
    if (player.activeBattle) {
      return this.buildRpgBattlePayload(player, player.activeBattle);
    }

    const xpNeed = xpNeededForLevel(player.level);
    const embed = new EmbedBuilder()
      .setTitle(`⚔️ Kawaragi Chronicles — Lv.${player.level} ${player.username}`)
      .setColor(0x7c3aed)
      .setDescription(
        (notice ? `${notice}\n\n` : '') +
        `**HP:** \`${player.hp}/${player.maxHp}\` \`${makeBar(player.hp, player.maxHp)}\`\n` +
        `**XP:** \`${player.xp}/${xpNeed}\` \`${makeBar(player.xp, xpNeed)}\`\n` +
        `**ATK:** \`${player.atk}\` • **DEF:** \`${player.def}\` • **🍜 Ramen:** \`${player.potions}\`\n` +
        `**Senjata:** ${player.weapon} • **Zirah:** ${player.armor}\n` +
        `**Saldo:** \`¥${player.yen.toLocaleString('id-ID')}\` • **Yokai Dikalahkan:** \`${player.monstersDefeated}\``,
      )
      .setFooter({ text: 'Jelajahi kuil untuk melawan Yokai atau kunjungi Toko Kuil!' });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`game:${player.userId}:rpg_explore`).setLabel('🌲 Jelajah Kuil').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`game:${player.userId}:rpg_shop`).setLabel('🏪 Toko Kuil').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`game:${player.userId}:home`).setLabel('⬅️ Menu /game').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row] };
  }

  private buildRpgBattlePayload(player: GamePlayerRecord, battle: ActiveBattleState) {
    const embed = new EmbedBuilder()
      .setTitle(`${battle.isBoss ? '👑 BOSS BATTLE — ' : '⚔️ Pertarungan Yokai — '}${battle.enemyEmoji} ${battle.enemyName} (Lv.${battle.enemyLevel})`)
      .setColor(battle.isBoss ? 0xdc2626 : 0x9333ea)
      .setDescription(
        `**Musuh:** \`${battle.enemyHp}/${battle.enemyMaxHp} HP\` \`${makeBar(battle.enemyHp, battle.enemyMaxHp)}\`\n` +
        `**Kamu (${player.username}):** \`${player.hp}/${player.maxHp} HP\` \`${makeBar(player.hp, player.maxHp)}\`\n` +
        `ATK \`${player.atk}\` • DEF \`${player.def}\` • 🍜 Ramen \`${player.potions}\` • Giliran #${battle.turn}\n\n` +
        `📜 **Log:**\n${battle.lastLog}`,
      );

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`game:${player.userId}:rpg_act:attack`).setLabel('⚔️ Serang').setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:rpg_act:skill`)
        .setLabel(battle.skillCd > 0 ? `✨ Skill (CD ${battle.skillCd})` : '✨ Spirit Skill')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(battle.skillCd > 0),
      new ButtonBuilder()
        .setCustomId(`game:${player.userId}:rpg_act:heal`)
        .setLabel(`🍜 Ramen (${player.potions})`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(player.potions <= 0),
      new ButtonBuilder().setCustomId(`game:${player.userId}:rpg_act:flee`).setLabel('🏃 Kabur').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row] };
  }

  private handleRpgExplore(player: GamePlayerRecord) {
    if (player.activeBattle) {
      return this.buildRpgBattlePayload(player, player.activeBattle);
    }

    // 15% kesempatan menemukan harta kuil tanpa bertarung
    if (this.randFn() < 0.15) {
      const foundYen = 55 + Math.floor(this.randFn() * 65);
      const foundRamen = this.randFn() < 0.35;
      player.yen += foundYen;
      if (foundRamen) player.potions += 1;
      this.deps.repo.saveGamePlayer(player);
      return this.buildRpgHubPayload(
        player,
        `✨ **Harta Tersembunyi Kuil!** Kamu menemukan kantong berisi **\`+¥${foundYen}\`**${foundRamen ? ' dan **1x 🍜 Ramen Hangat**' : ''}!`,
      );
    }

    const eligible = RPG_ENEMIES.filter((e) => e.minLevel <= player.level);
    const tpl = this.pickRandom(eligible.length > 0 ? eligible : [RPG_ENEMIES[0]!]);
    const scale = 1 + Math.max(0, player.level - tpl.minLevel) * 0.12;

    const maxHp = Math.round(tpl.baseHp * scale);
    const battle: ActiveBattleState = {
      enemyName: tpl.name,
      enemyEmoji: tpl.emoji,
      enemyLevel: Math.max(tpl.minLevel, player.level),
      enemyHp: maxHp,
      enemyMaxHp: maxHp,
      enemyAtk: Math.round(tpl.baseAtk * scale),
      enemyDef: Math.round(tpl.baseDef * scale),
      rewardYen: Math.round(tpl.baseYen * scale),
      rewardXp: Math.round(tpl.baseXp * scale),
      isBoss: Boolean(tpl.isBoss),
      skillCd: 0,
      turn: 1,
      lastLog: `${tpl.emoji} **${tpl.name}** muncul dari balik kabut kuil! Pilih aksimu!`,
    };

    player.activeBattle = battle;
    this.deps.repo.saveGamePlayer(player);
    return this.buildRpgBattlePayload(player, battle);
  }

  private handleRpgBattleAction(player: GamePlayerRecord, act: string) {
    const battle = player.activeBattle;
    if (!battle) {
      return this.buildRpgHubPayload(player, 'Tidak ada pertarungan yang aktif.');
    }

    const logs: string[] = [];
    if (act === 'flee') {
      if (this.randFn() < 0.75) {
        player.activeBattle = null;
        this.deps.repo.saveGamePlayer(player);
        return this.buildRpgHubPayload(player, `🏃 Kamu berhasil melarikan diri dari **${battle.enemyName}**!`);
      }
      logs.push(`🏃 Gagal kabur! **${battle.enemyName}** menghadang langkahmu.`);
    } else if (act === 'heal') {
      if (player.potions <= 0) {
        logs.push('🍜 Ramen habis! Pilih aksi lain.');
        battle.lastLog = logs.join('\n');
        this.deps.repo.saveGamePlayer(player);
        return this.buildRpgBattlePayload(player, battle);
      }
      player.potions -= 1;
      const healAmt = Math.max(25, Math.round(player.maxHp * 0.55));
      player.hp = Math.min(player.maxHp, player.hp + healAmt);
      logs.push(`🍜 Kamu menyantap Ramen Hangat dan memulihkan **+${healAmt} HP**!`);
    } else if (act === 'skill' && battle.skillCd === 0) {
      const rawDmg = Math.round(player.atk * 1.65 - battle.enemyDef * 0.4 + this.randFn() * 6);
      const dmg = Math.max(8, rawDmg);
      battle.enemyHp = Math.max(0, battle.enemyHp - dmg);
      battle.skillCd = 2;
      logs.push(`✨ **Kawaragi Spirit Slash!** Menghantam **${battle.enemyName}** sebesar **${dmg} DMG**!`);
    } else {
      const isCrit = this.randFn() < 0.18;
      const base = player.atk - battle.enemyDef * 0.45 + this.randFn() * 5;
      const dmg = Math.max(5, Math.round(base * (isCrit ? 1.5 : 1)));
      battle.enemyHp = Math.max(0, battle.enemyHp - dmg);
      logs.push(`⚔️ Kamu menyerang dengan **${player.weapon}**${isCrit ? ' (**CRIT!**)' : ''} → **${dmg} DMG**!`);
    }

    // Cek kemenangan
    if (battle.enemyHp <= 0) {
      player.activeBattle = null;
      player.monstersDefeated += 1;
      player.yen += battle.rewardYen;
      const lvlUp = applyXpAndLevelUp(player, battle.rewardXp);
      this.deps.repo.saveGamePlayer(player);
      return this.buildRpgHubPayload(
        player,
        `🏆 **MENANG!** ${battle.enemyEmoji} **${battle.enemyName}** berhasil dikalahkan!\n` +
        `• Hadiah: **\`+¥${battle.rewardYen}\`** • **\`+${battle.rewardXp} XP\`**` +
        (lvlUp > 0 ? `\n• 🎉 **NAIK LEVEL → Lv.${player.level}!** (HP Penuh, ATK & DEF meningkat!)` : ''),
      );
    }

    // Giliran musuh
    if (battle.skillCd > 0 && act !== 'skill') {
      battle.skillCd -= 1;
    }
    const enemyDmg = Math.max(3, Math.round(battle.enemyAtk - player.def * 0.5 + this.randFn() * 4));
    player.hp = Math.max(0, player.hp - enemyDmg);
    logs.push(`${battle.enemyEmoji} **${battle.enemyName}** membalas serangan → **-${enemyDmg} HP**!`);

    // Cek kekalahan
    if (player.hp <= 0) {
      const fee = Math.min(player.yen, 20);
      player.yen -= fee;
      player.hp = Math.max(25, Math.round(player.maxHp * 0.5));
      player.activeBattle = null;
      this.deps.repo.saveGamePlayer(player);
      return this.buildRpgHubPayload(
        player,
        `💫 **Kamu Tumbang!** Pendeta Kuil Kawaragi menyelamatkanmu (HP dipulihkan 50%, biaya perawatan \`¥${fee}\`).`,
      );
    }

    battle.turn += 1;
    battle.lastLog = logs.join('\n');
    this.deps.repo.saveGamePlayer(player);
    return this.buildRpgBattlePayload(player, battle);
  }

  private buildRpgShopPayload(player: GamePlayerRecord, notice?: string) {
    const lines = SHOP_ITEMS.map((item) => `• **${item.name}** — \`¥${item.price}\` *(${item.desc})*`);
    const embed = new EmbedBuilder()
      .setTitle('🏪 Toko Kuil Kawaragi')
      .setColor(0x10b981)
      .setDescription(
        (notice ? `${notice}\n\n` : '') +
        `**Saldo kamu:** \`¥${player.yen.toLocaleString('id-ID')}\` • **HP:** \`${player.hp}/${player.maxHp}\` • **🍜 Ramen:** \`${player.potions}\`\n` +
        `**Gear saat ini:** ${player.weapon} | ${player.armor}\n\n` +
        lines.join('\n'),
      );

    const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      SHOP_ITEMS.slice(0, 4).map((item) =>
        new ButtonBuilder()
          .setCustomId(`game:${player.userId}:rpg_buy:${item.id}`)
          .setLabel(`${item.shortLabel} ¥${item.price}`)
          .setStyle(ButtonStyle.Primary)
          .setDisabled(player.yen < item.price),
      ),
    );
    const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...SHOP_ITEMS.slice(4).map((item) =>
        new ButtonBuilder()
          .setCustomId(`game:${player.userId}:rpg_buy:${item.id}`)
          .setLabel(`${item.shortLabel} ¥${item.price}`)
          .setStyle(ButtonStyle.Primary)
          .setDisabled(player.yen < item.price),
      ),
      new ButtonBuilder().setCustomId(`game:${player.userId}:rpg`).setLabel('⬅️ Kembali RPG').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row1, row2] };
  }

  private handleRpgBuy(player: GamePlayerRecord, itemId: string) {
    const item = SHOP_ITEMS.find((x) => x.id === itemId);
    if (!item) return this.buildRpgShopPayload(player, '⚠️ Barang tidak ditemukan.');
    if (player.yen < item.price) {
      return this.buildRpgShopPayload(player, `❌ Yen tidak cukup! Butuh \`¥${item.price}\`.`);
    }

    if (item.kind === 'weapon' && player.weapon === item.name) {
      return this.buildRpgShopPayload(player, `ℹ️ Kamu sudah menggunakan **${item.name}**.`);
    }
    if (item.kind === 'armor' && player.armor === item.name) {
      return this.buildRpgShopPayload(player, `ℹ️ Kamu sudah menggunakan **${item.name}**.`);
    }

    player.yen -= item.price;
    if (item.kind === 'potion') {
      player.potions += 1;
    } else if (item.kind === 'rest') {
      player.hp = player.maxHp;
    } else if (item.kind === 'weapon') {
      const baseAtk = 15 + (player.level - 1) * 4;
      player.weapon = item.name;
      player.atk = baseAtk + (item.atkBonus ?? 0);
    } else if (item.kind === 'armor') {
      const baseDef = 6 + (player.level - 1) * 2;
      const baseHp = 100 + (player.level - 1) * 18;
      player.armor = item.name;
      player.def = baseDef + (item.defBonus ?? 0);
      player.maxHp = baseHp + (item.hpBonus ?? 0);
      player.hp = Math.min(player.maxHp, player.hp + (item.hpBonus ?? 0));
    }

    this.deps.repo.saveGamePlayer(player);
    return this.buildRpgShopPayload(player, `✅ Berhasil membeli **${item.name}**!`);
  }

  private buildProfilePayload(player: GamePlayerRecord) {
    const itemsText =
      player.gachaItems.length > 0
        ? player.gachaItems.map((it) => `• ${it}`).join('\n')
        : '_Belum ada koleksi Omamori. Tarik Omikuji harian untuk dapat Gacha gratis!_';

    const embed = new EmbedBuilder()
      .setTitle(`🎒 Profil Petualang — ${player.username}`)
      .setColor(0x0ea5e9)
      .setDescription(
        `**Statistik RPG:**\n` +
        `• Level: \`Lv.${player.level}\` (\`${player.xp}/${xpNeededForLevel(player.level)} XP\`)\n` +
        `• HP: \`${player.hp}/${player.maxHp}\` • ATK: \`${player.atk}\` • DEF: \`${player.def}\`\n` +
        `• Gear: **${player.weapon}** & **${player.armor}**\n` +
        `• Saldo: \`¥${player.yen.toLocaleString('id-ID')}\` • Yokai Dikalahkan: \`${player.monstersDefeated}\`\n\n` +
        `**Skor Arcade:**\n` +
        `• Quiz JP Benar: \`${player.quizScore}\` • Streak Shiritori: \`${player.shiritoriStreak}\` • Streak Omikuji: \`${player.streak} hari\`\n\n` +
        `**🎁 Koleksi Omamori (${player.gachaItems.length}/${GACHA_POOL.length}):**\n${itemsText}`,
      );

    return { embeds: [embed], components: [this.backHomeRow(player.userId)] };
  }

  private buildLeaderboardPayload(player: GamePlayerRecord, sortBy: 'level' | 'yen' | 'quiz') {
    const top = this.deps.repo.getGameLeaderboard(sortBy, 10);
    const medals = ['🥇', '🥈', '🥉'];
    const titleSuffix = sortBy === 'yen' ? 'Tajir Yen (¥)' : sortBy === 'quiz' ? 'Master Quiz JP' : 'Level JP-RPG';

    const lines =
      top.length > 0
        ? top.map((p, idx) => {
            const medal = medals[idx] ?? `**#${idx + 1}**`;
            const stat =
              sortBy === 'yen'
                ? `\`¥${p.yen.toLocaleString('id-ID')}\` (Lv.${p.level})`
                : sortBy === 'quiz'
                  ? `Quiz \`${p.quizScore}\` • Shiritori \`${p.shiritoriStreak}\``
                  : `\`Lv.${p.level}\` (${p.xp} XP • ${p.monstersDefeated} Yokai)`;
            return `${medal} **${p.username}** — ${stat}`;
          })
        : ['_Belum ada petualang yang tercatat._'];

    const embed = new EmbedBuilder()
      .setTitle(`🏆 Leaderboard Kawaragi — ${titleSuffix}`)
      .setColor(0xf59e0b)
      .setDescription(lines.join('\n'));

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`game:${player.userId}:lb:level`).setLabel('⚔️ Level RPG').setStyle(sortBy === 'level' ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`game:${player.userId}:lb:yen`).setLabel('💴 Tajir Yen').setStyle(sortBy === 'yen' ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`game:${player.userId}:lb:quiz`).setLabel('🧠 Master Quiz').setStyle(sortBy === 'quiz' ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`game:${player.userId}:home`).setLabel('⬅️ Menu /game').setStyle(ButtonStyle.Secondary),
    );

    return { embeds: [embed], components: [row] };
  }

  private backHomeRow(userId: string) {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`game:${userId}:home`).setLabel('⬅️ Menu /game').setStyle(ButtonStyle.Secondary),
    );
  }
}
