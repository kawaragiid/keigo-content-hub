# Rancangan Konsep & Arsitektur Detail — Keigo Content Hub (v2)

Dokumen ini menjadi acuan teknis resmi proyek **Keigo Content Hub**: sistem bot kontroler & pemantauan lalu lintas konten berbasis **Discord**, **WhatsApp Channel**, **Instagram Multi-Akun**, **TikTok**, **Media Vault**, dan **Push-Only Outbound Webhook API**.

---

## 1. Tujuan & Prinsip Desain
1. **Biaya Operasional Rp0 (Zero-Cost Self-Hosted)**: Tanpa API scraper berbayar, tanpa database terpisah (SQLite WAL), dan tanpa headless browser berat sebagai scraper utama (target total RAM **~200–350 MB** agar jalan di STB Linux/PC rumah/Oracle Always Free).
2. **Modular Penuh (Ports & Adapters)**: Kontrak standar di `@keigo/contracts` memisahkan **Ingestor**, **Core Pipeline**, **Storage Adapter**, dan **Publisher**. Menambah platform masuk atau tujuan keluar baru tidak mengubah logika router/moderasi/vault.
3. **Push-Only Network Security**: Mesin tidak perlu membuka port publik ke internet. Hub terhubung keluar ke Discord Gateway, Discord Webhook, sumber scraping, dan menembakkan **Outbound Push Webhook** ke server web/platform tujuan. Endpoint REST/RSS internal tetap disediakan di `127.0.0.1` untuk kebutuhan lokal atau Cloudflare Tunnel di masa depan.
4. **Ramah Akun Tumbal**: Staggered & Adaptive Polling, LRU burner session rotation, kuota request per jam, enkripsi AES-256-GCM pada session/cookie, dan Circuit Breaker otomatis (`COOLDOWN` / `CHALLENGE`).

---

## 2. Diagram Arsitektur & Aliran Data

```text
[LAYER 1: INGESTOR PLUGINS]            [LAYER 2: CORE ENGINE & VAULT]
+---------------------------+
| wa-baileys (WA Channel)   |--+       +------------------------------------+
+---------------------------+  |       | 1. Seed & Catch-Up Guard           |
| ig-worker (instagrapi)    |--+------>| 2. Debounce (WA) & Batch (Story)   |
+---------------------------+  |       | 3. Normalizer & Deduplicator       |
| tiktok-worker (yt-dlp)    |--+       | 4. Media Vault + ffmpeg (1-thread) |
+---------------------------+  |       |    (StorageAdapter: local-vault)   |
| manual (/ingest & API)    |--+       +-----------------+------------------+
+---------------------------+                            |
                                                         v
[CONTROL PLANE]                        +------------------------------------+
+---------------------------+          | 5. TRAFFIC CONTROLLER (SQLite WAL) |
| Discord Admin (3 Channel) |<-------->| - Routing Rules & Keyword Filter   |
| #admin-control            |          | - Per-Destination Templates        |
| #admin-queue              |          | - Hybrid: Auto / Moderation        |
| #admin-logs (Alert & DLQ) |          | - Atomic Moderator Lock & Schedule |
+---------------------------+          | - Digest Builder & Reshare Engine  |
| Local API (127.0.0.1:3000)|          +--------+-----------------+---------+
| REST Feed, RSS, Ingest    |                   |                 |
+---------------------------+                   |                 v
                                                |    +-----------------------+
[LAYER 3: PUBLISHER PLUGINS — PUSH-ONLY]        |    | 6. DISPATCHER & DLQ   |
+-----------------------------------------------+--->| - Per-Target Throttle |
| discord-webhook  --> Custom Name/Avatar, Embed,    | - Auto-Retry Backoff  |
|                      Anti-Mention Guard, Edit/Del  | - Dead-Letter Queue   |
| outbound-webhook --> HTTP POST (Multipart / JSON)  +-----------------------+
|                      + HMAC-SHA256 ke Web/CMS/n8n  |
+----------------------------------------------------+
```

---

## 3. Tujuh Alur Operasional Inti

1. **Alur Inisialisasi Target (`Seed Mode`)**:
   - `cursor_only` (default): Saat `/target add` pertama kali, bot mengambil ID item terbaru sebagai `last_seen_cursor` tanpa menerbitkan konten lama.
   - `archive_last_n`: Menyimpan maksimal N postingan terakhir ke Arsip (`status = archived`) tanpa membanjiri `#admin-queue` atau channel publik.
2. **Alur Debounce WA & Batching IG Story**:
   - **WA Debounce**: Pesan teks + foto/video yang dikirim beruntun dari WA Channel yang sama dalam jendela `18 detik` (maksimal `45 detik` / 10 media) digabung menjadi 1 `NormalizedContent`.
   - **IG Story Batching**: Default `batch_stories = true` menggabungkan seluruh Story baru dalam 1 siklus polling menjadi 1 paket `ig_story_batch`. Dapat dimatikan per target (`batch_stories = false`) jika ingin moderasi 1-per-1.
3. **Alur Catch-Up Aman Pasca-Offline**:
   - Jika item baru melebihi `CATCHUP_AUTO_LIMIT` (default `3`), jumlah dibatasi hingga `CATCHUP_MAX_ITEMS` (default `10`), ditandai `is_catchup = 1`, dan dipaksa masuk `#admin-queue` meski target berstatus `auto_publish`.
4. **Alur Traffic Controller, Keyword Filter & Template**:
   - Evaluasi `include_keywords` (whitelist) dan `exclude_keywords` (blacklist) — mendukung substring maupun `/regex/i`. Jika tersaring, item berstatus `filtered` (tetap ada di arsip).
   - Mendukung beberapa `routing_rules` per target sehingga 1 sumber bisa dikirim ke beberapa channel Discord dan Outbound Webhook sekaligus dengan template & mention role berbeda.
   - **Anti-Mention Guard**: `allowed_mentions` memblokir `@everyone`/`@here` dari caption luar dan hanya mengizinkan `mention_role_id` dari konfigurasi admin.
5. **Alur Moderasi Profesional (`#admin-queue`)**:
   - **Atomic Moderator Lock**: Mengunci item di level transaksi SQLite saat moderator mengklik `Edit & Teruskan` atau `Jadwalkan` (TTL 5 menit), mencegah dua moderator mengirim ganda.
   - Mendukung **Teruskan**, **Edit & Teruskan**, **Pilih Tujuan Multi-Select**, **Jadwalkan (`SCHEDULED`)**, dan **Tolak & Arsipkan (`REJECTED`)**.
6. **Alur Media Vault, Arsip Mingguan, Reshare & Digest**:
   - Semua media disimpan di `data/vault/<platform>/<YYYY-MM>/<archive_code>/`. Video melebihi batas Discord (10 MB default) dikompresi 1x memakai `ffmpeg -threads 1` agar hemat disk & instan saat **Reshare** beberapa minggu kemudian.
   - **Auto-Pruning Harian**: Menghapus file fisik yang melewati `RETENTION_DAYS` (default 21 hari) atau ketika total folder melebihi `MAX_VAULT_GB` (hapus FIFO dari tertua) sambil menjaga metadata teks di SQLite (`is_pruned = 1`).
   - **Digest**: `/digest create` menggabungkan beberapa `Archive ID` menjadi 1 pengumuman rekap; jadwal otomatis via tabel `digest_schedules`.
7. **Alur Pasca-Terbit, Retry & Dead-Letter Queue (DLQ)**:
   - `delivery_logs` mencatat `external_message_id` tiap tujuan sehingga `/post edit` dan `/post recall` menyinkronkan perubahan/penghapusan ke Discord dan menembakkan `content.updated` / `content.deleted` ke Outbound Webhook.
   - Kegagalan pengiriman diulang otomatis (backoff `30s → 2m → 10m`). Jika tetap gagal, masuk `dead_letter_jobs` dan muncul kartu di `#admin-logs` lengkap dengan tombol **`Coba Lagi`** dan **`Abaikan`**.

---

## 4. Kontrak Outbound Push Webhook (Integrasi Web/Platform Lain)

Setiap request keluar membawa header:
- `X-Hub-Event`: `content.published` | `content.updated` | `content.deleted` | `content.reshared` | `digest.published`
- `X-Hub-Delivery`: UUID pengiriman (untuk deduplikasi/idempotency penerima)
- `X-Hub-Timestamp`: Unix timestamp detik
- `X-Hub-Signature-256`: `sha256=<HMAC-SHA256(secret, timestamp + "." + raw_json_payload)>`

Mode pengiriman per tujuan:
- **`multipart`** *(default)*: Mengirim `multipart/form-data` berisi field `payload` (JSON string) + file media `media_0`, `media_1`, ... langsung dari Media Vault.
- **`json`**: Mengirim `application/json` (cocok jika menggunakan storage URL eksternal atau metadata saja).
