# Keigo Content Hub — Modular Discord Traffic Controller & Multi-Platform Scraper

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/kawaragiid/keigo-content-hub/blob/main/notebooks/keigo_content_hub_colab.ipynb)

Sistem hub konten modular ringan (~250–350 MB RAM, **Rp0 API / Self-Hosted**) yang mengumpulkan konten dari **WhatsApp Channel**, **Instagram Multi-Akun (Feed, Reels, Stories)**, dan **TikTok (Video & Slideshow)**, mengelolanya lewat **Media Vault & Traffic Controller**, dan menerbitkannya melalui **Discord Webhook (custom avatar/nama)** serta **Push-Only Outbound Webhook (HMAC-SHA256)** ke website atau platform lain.

## Fitur Utama

- **3 Channel Admin Discord + RBAC (`Super Admin` & `Moderator`)**:
  - `#admin-control`: Live pinned status dashboard + slash commands konfigurasi (`/target`, `/dest`, `/template`, `/route`, `/account`, `/system`).
  - `#admin-queue`: Kartu moderasi interaktif (`Teruskan`, `Edit & Teruskan`, `Pilih Tujuan`, `Jadwalkan`, `Tolak & Arsipkan`) dengan **Atomic Moderator Lock** anti-bentrok.
  - `#admin-logs`: Alert akun tumbal IG (`429`/`Challenge`), Pairing Code WA Baileys, kartu **Dead-Letter Queue (DLQ)** dengan tombol `Coba Lagi`, dan Audit Log lengkap.
- **Alur Lalu Lintas Canggih**:
  - **Hybrid per-target**: `auto_publish` vs `moderation` (atau override per routing rule).
  - **Seed Mode Anti-Flood**: Saat target baru ditambah, default hanya mencatat cursor terakhir agar konten lama tidak membanjiri channel.
  - **Catch-Up Guard Pasca-Offline**: Jika konten menumpuk saat bot sempat mati, otomatis dibatasi & dialihkan ke `#admin-queue`.
  - **WA Channel Debounce (18–45 dtk)** & **IG Story Batching** (default gabung per siklus cek, bisa override per target).
  - **Pasca-Terbit Sinkron**: `/post edit` & `/post recall` memperbarui/menghapus pesan di Discord **sekaligus** mendorong event `content.updated` / `content.deleted` ke Outbound Webhook.
  - **Arsip Mingguan & Reshare + Digest**: Simpan media 21–30 hari di Media Vault (`ffmpeg` 1-thread kompresi opsional + auto-prune usia & kuota FIFO), cari via `/archive search`, kirim ulang via `/archive reshare`, atau gabung jadi rekap via `/digest create`.
- **Arsitektur Plugin Modular (Ports & Adapters)**:
  - `IngestorPlugin`: `wa-baileys`, `ig-worker` (`instagrapi` + Account Pool + Circuit Breaker), `tiktok-worker` (`yt-dlp`), `manual-ingest` (`/ingest <url>`).
  - `PublisherPlugin`: `discord-webhook`, `outbound-webhook` (Push-Only HTTP `multipart/form-data` atau `json` + `HMAC-SHA256`), siap ditambah Telegram/CMS kapan saja.
  - `StorageAdapter`: `local-vault` (default), siap ditambah R2/Drive.
  - **Push-Only & Local API (`127.0.0.1:3000`)**: Zero open public port! Endpoint internal REST JSON Feed (`/api/v1/feed`), RSS (`/feed.xml`), Media Proxy, dan Ingest API tersedia lokal di `127.0.0.1`.

## Struktur Monorepo

```text
keigo-content-hub/
├── docker-compose.yml                        # 1 perintah jalankan core + scraper-worker
├── .env.example
├── packages/contracts/                       # Kontrak TypeScript & interface plugin modular
├── apps/
│   ├── core/                                 # Node.js 22 + TypeScript (Discord, WA Baileys, Router, Vault, SQLite)
│   └── scraper-worker/                       # Python 3.12 FastAPI internal (instagrapi + yt-dlp)
├── notebooks/
│   └── keigo_content_hub_colab.ipynb         # Runner 1-klik untuk testing di Google Colab
├── scripts/
│   ├── setup-native.sh                       # Installer otomatis tanpa Docker (STB/Armbian/PC)
│   └── start-all.sh                          # Launcher terpadu Python Worker + Node.js Core
└── docs/
    ├── ARCHITECTURE_BLUEPRINT.md             # Rancangan konsep detail v2
    └── DEPLOY_ZERO_COST.md                   # Panduan setup Discord, akun tumbal, & deploy Rp0
```

## Quick Start

### 1. Uji Coba Cepat di Google Colab (Tanpa Server)
Klik badge **Open in Colab** di atas (atau buka [`notebooks/keigo_content_hub_colab.ipynb`](notebooks/keigo_content_hub_colab.ipynb)):
1. Jalankan **Cell 1** untuk clone repo, pasang Node.js 22 + `pnpm` + `ffmpeg`, build TypeScript, dan instal dependensi Python.
2. *(Opsional)* Jalankan **Cell 2** jika ingin restore/backup `.env`, `bot.db`, dan `wa-auth` ke Google Drive.
3. Isi `DISCORD_TOKEN` dan ID server/channel di **Cell 3** (atau gunakan **Colab Secrets 🔑**) untuk membuat `.env` lokal.
4. Jalankan **Cell 5** untuk menyalakan **Python Scraper Worker** + **Node.js Core & Discord Bot** sekaligus, lalu cek di **Cell 6** / Discord!

### 2. Menggunakan Docker Compose (Direkomendasikan untuk Produksi)
```bash
cp .env.example .env
# Isi DISCORD_TOKEN, ID channel admin, ID role, dan ENCRYPTION_KEY (64 char hex)
docker compose up -d --build
```

### 3. Menggunakan Native Linux (STB Armbian / PC Rumahan / Dev)
```bash
bash scripts/setup-native.sh
# Edit .env (isi DISCORD_TOKEN, ID channel admin, ID role), lalu jalankan 1 perintah:
bash scripts/start-all.sh
```

### 4. Menjalankan Automated Tests
```bash
pnpm test
PYTHONPATH=apps/scraper-worker apps/scraper-worker/.venv/bin/pytest apps/scraper-worker/tests
```

Lihat dokumentasi lengkap di [`docs/ARCHITECTURE_BLUEPRINT.md`](docs/ARCHITECTURE_BLUEPRINT.md) dan [`docs/DEPLOY_ZERO_COST.md`](docs/DEPLOY_ZERO_COST.md).
