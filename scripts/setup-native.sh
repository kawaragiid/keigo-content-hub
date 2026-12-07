#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Keigo Content Hub: Native Setup (Zero-Cost / STB / Local Linux) ==="

command -v node >/dev/null 2>&1 || { echo "Error: Node.js (>=22) belum terpasang."; exit 1; }
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js minimal versi 22 (terdeteksi v$(node -v))."
  exit 1
fi
command -v pnpm >/dev/null 2>&1 || { echo "Error: pnpm belum terpasang. Jalankan: npm i -g pnpm"; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "Error: Python 3.11+ belum terpasang."; exit 1; }

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "[PERINGATAN] ffmpeg belum terpasang. Kompresi video otomatis akan dilewati (disarankan: sudo apt-get install -y ffmpeg)."
fi

echo "[1/4] Menginstal dependensi Node.js workspace & membuild TypeScript..."
pnpm install
pnpm -r build

echo "[2/4] Menyiapkan virtualenv Python untuk scraper-worker..."
python3 -m venv apps/scraper-worker/.venv
apps/scraper-worker/.venv/bin/pip install --upgrade pip
apps/scraper-worker/.venv/bin/pip install -r apps/scraper-worker/requirements.txt

echo "[3/4] Membuat direktori data persisten..."
mkdir -p data/vault data/wa-auth data/backups data/tmp

if [ ! -f .env ]; then
  echo "[4/4] Membuat .env dari .env.example beserta key acak..."
  cp .env.example .env
  ENC_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  WORKER_SEC="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
  API_KEY="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
  sed -i "s|0000000000000000000000000000000000000000000000000000000000000000|${ENC_KEY}|g" .env
  sed -i "s|change_this_internal_worker_secret|${WORKER_SEC}|g" .env
  sed -i "s|change_this_local_api_key|${API_KEY}|g" .env
  echo "File .env berhasil dibuat. Silakan isi DISCORD_TOKEN, ID channel admin, dan ID role sebelum menjalankan bot."
else
  echo "[4/4] File .env sudah ada, dilewati."
fi

echo ""
echo "Setup selesai! Cara menjalankan:"
echo "  Opsi 1 (1 perintah terpadu): bash scripts/start-all.sh  (atau: pnpm start:all)"
echo "  Opsi 2 (2 terminal terpisah):"
echo "    Terminal 1: PYTHONPATH=apps/scraper-worker apps/scraper-worker/.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8787"
echo "    Terminal 2: pnpm start:core"
