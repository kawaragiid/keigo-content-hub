# Panduan Deploy Rp0 (Zero-Cost) & Setup Operasional

Panduan lengkap menjalankan **Keigo Content Hub** dari nol hingga siap produksi dengan biaya seminimal mungkin (bahkan Rp0/bulan).

---

## 1. Menyiapkan Bot Discord & 3 Channel Admin

1. Buka [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.
2. Masuk menu **Bot**:
   - Aktifkan **Server Members Intent** & **Message Content Intent**.
   - Salin `Bot Token` ke `.env` (`DISCORD_TOKEN`).
   - Di menu **OAuth2 → URL Generator**, centang scope `bot` dan `applications.commands`, lalu pilih permission: `Manage Webhooks`, `Send Messages`, `Embed Links`, `Attach Files`, `Manage Messages`, `Create Public Threads`, `Add Reactions`, `Read Message History`. Invite bot ke server Anda.
3. Di server Discord Anda:
   - Aktifkan *Developer Mode* di User Settings → Advanced agar bisa klik kanan **Copy ID**.
   - Buat kategori khusus mis. `🤖 BOT ADMIN`, lalu buat 3 channel privat (hanya boleh dilihat oleh Role **Super Admin** & **Moderator**):
     - `#admin-control` → isi ke `ADMIN_CONTROL_CHANNEL_ID`
     - `#admin-queue` → isi ke `ADMIN_QUEUE_CHANNEL_ID`
     - `#admin-logs` → isi ke `ADMIN_LOGS_CHANNEL_ID`
   - Buat 2 Role: **Super Admin** (`SUPER_ADMIN_ROLE_ID`) dan **Moderator** (`MODERATOR_ROLE_ID`).

---

## 2. Menyiapkan Akun Tumbal (WA & Instagram)

### WhatsApp Channel (`Baileys`)
- Gunakan 1 nomor WA khusus/cadangan yang **100% read-only** (jangan dipakai blast pesan).
- Follow WA Channel target dari HP tersebut terlebih dahulu agar lebih mudah ditemukan JID-nya (`xxx@newsletter`).
- Jalankan pairing dari Discord lewat `/account wa-pair phone:628xxxx` → ketik **Pairing Code 8 digit** yang dikirim bot secara privat/ephemeral di HP (Perangkat Tertaut → Tautkan dengan nomor telepon).

### Instagram Multi-Akun (`instagrapi`)
- Siapkan **2–3 akun tumbal IG** yang sudah berumur / terpakai normal beberapa hari.
- Ambil JSON session `instagrapi` dari environment lokal yang aman (`client.get_settings()` di Python → `json.dumps(...)`), lalu masukkan melalui command Discord **`/account ig-add`** yang membuka **Modal Privat** (session tidak akan muncul di chat, langsung dienkripsi AES-256-GCM ke SQLite).
- Jangan menaruh interval polling terlalu rapat: untuk akun yang jarang update, gunakan **20–45 menit**. Bot otomatis merotasi akun tumbal (LRU) dan mengistirahatkan akun jika muncul `429`.

---

## 3. Pilihan Hosting Rp0 / Ultra-Hemat

### Opsi A: STB Linux (Armbian) / Mini-PC / Laptop Bekas di Rumah *(Paling Aman untuk Akun Tumbal)*
- **Keunggulan**: Biaya sewa Rp0 + menggunakan **IP residensial rumah**, sehingga akun tumbal IG dan TikTok jauh lebih jarang terkena *checkpoint/429* dibanding IP datacenter VPS.
- Jalankan dengan `bash scripts/setup-native.sh` atau `docker compose up -d`.
- Karena mode jaringan **Push-Only**, Anda **tidak perlu port forwarding router atau IP publik** sama sekali!

### Opsi B: Oracle Cloud Always Free (ARM Ampere A1)
- Gratis selamanya hingga **4 OCPU, 24 GB RAM, 200 GB SSD**.
- Instal Docker + Docker Compose, clone repo ini, isi `.env`, jalankan `docker compose up -d --build`.

---

## 4. Contoh Penerima Outbound Webhook (Website / Node.js / PHP)

Gunakan kode verifikasi HMAC berikut di server website tujuan Anda agar hanya menerima kiriman sah dari Keigo Content Hub:

### Node.js / Express
```js
import crypto from "node:crypto";

export function verifyHubWebhook(secret, req) {
  const ts = req.headers["x-hub-timestamp"];
  const sig = req.headers["x-hub-signature-256"];
  // Jika mode multipart, rawPayload = req.body.payload (string JSON)
  // Jika mode json, rawPayload = rawBody string
  const rawPayload = typeof req.body?.payload === "string" ? req.body.payload : req.rawBody;
  const expected = "sha256=" + crypto
    .createHmac("sha256", secret)
    .update(`${ts}.${rawPayload}`)
    .digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig || "")));
}
```

### PHP
```php
<?php
$secret = 'secret_webhook_anda';
$ts  = $_SERVER['HTTP_X_HUB_TIMESTAMP'] ?? '';
$sig = $_SERVER['HTTP_X_HUB_SIGNATURE_256'] ?? '';
$rawPayload = $_POST['payload'] ?? file_get_contents('php://input');
$expected = 'sha256=' . hash_hmac('sha256', $ts . '.' . $rawPayload, $secret);
if (!hash_equals($expected, $sig)) {
    http_response_code(401);
    exit('Invalid signature');
}
$data = json_decode($rawPayload, true);
// Proses $data['event'] (content.published / content.updated / content.deleted) & $_FILES['media_0'], ...
```

---

## 5. Repositori GitHub (`kawaragiid`)

Kode sumber proyek ini tersedia di:
- `https://github.com/kawaragiid/keigo-content-hub`

Untuk meng-clone dan menjalankan langsung secara native:
```bash
git clone https://github.com/kawaragiid/keigo-content-hub.git
cd keigo-content-hub
bash scripts/setup-native.sh
# Edit .env lalu jalankan:
bash scripts/start-all.sh
```

---

## 6. Uji Coba Cepat via Google Colab

Anda dapat menguji bot secara interaktif tanpa server menggunakan notebook [`notebooks/keigo_content_hub_colab.ipynb`](../notebooks/keigo_content_hub_colab.ipynb):
- Buka langsung via 1-klik: `https://colab.research.google.com/github/kawaragiid/keigo-content-hub/blob/main/notebooks/keigo_content_hub_colab.ipynb`
- Jalankan **Cell 1** (setup Node.js 22, build, dan dependensi Python), **Cell 3** (isi `DISCORD_TOKEN` / gunakan Colab Secrets), dan **Cell 5** untuk menyalakan Worker + Bot Discord.
- Gunakan **Cell 2** & **Cell 8** bila ingin mem-backup/restore `data/bot.db` dan `.env` ke Google Drive dengan aman (database aktif tetap berada di disk lokal Colab agar kompatibel dengan SQLite WAL).
