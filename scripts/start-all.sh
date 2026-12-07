#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f .env ]; then
  echo "Error: File .env tidak ditemukan di $ROOT_DIR."
  echo "Salin .env.example menjadi .env (atau jalankan: bash scripts/setup-native.sh) lalu isi konfigurasi Anda."
  exit 1
fi

if [ -x "$ROOT_DIR/apps/scraper-worker/.venv/bin/python" ]; then
  PYTHON_BIN="$ROOT_DIR/apps/scraper-worker/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3)"
else
  echo "Error: python3 tidak ditemukan."
  exit 1
fi

eval "$("$PYTHON_BIN" - <<'PY'
import os, shlex
from pathlib import Path

env_file = Path('.env')
vals = {}
for raw in env_file.read_text(encoding='utf-8').splitlines():
    line = raw.strip()
    if not line or line.startswith('#') or '=' not in line:
        continue
    if line.startswith('export '):
        line = line[7:].strip()
    k, v = line.split('=', 1)
    k, v = k.strip(), v.strip()
    if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
        v = v[1:-1]
    vals[k] = v

host = os.environ.get('WORKER_HOST') or vals.get('WORKER_HOST') or '127.0.0.1'
port = os.environ.get('WORKER_PORT') or vals.get('WORKER_PORT') or '8787'
print(f"WORKER_HOST={shlex.quote(host)}")
print(f"WORKER_PORT={shlex.quote(port)}")
PY
)"

WORKER_PID=""
CORE_PID=""

cleanup() {
  trap - INT TERM EXIT
  if [ -n "$CORE_PID" ] && kill -0 "$CORE_PID" 2>/dev/null; then
    kill -TERM "$CORE_PID" 2>/dev/null || true
    wait "$CORE_PID" 2>/dev/null || true
  fi
  if [ -n "$WORKER_PID" ] && kill -0 "$WORKER_PID" 2>/dev/null; then
    kill -TERM "$WORKER_PID" 2>/dev/null || true
    wait "$WORKER_PID" 2>/dev/null || true
  fi
}

trap cleanup INT TERM EXIT

echo "[1/3] Menjalankan Python Scraper Worker di http://${WORKER_HOST}:${WORKER_PORT} ..."
PYTHONPATH="$ROOT_DIR/apps/scraper-worker" \
  "$PYTHON_BIN" -m uvicorn app.main:app --host "$WORKER_HOST" --port "$WORKER_PORT" &
WORKER_PID=$!

echo "[2/3] Menunggu Scraper Worker sehat (/health)..."
WORKER_READY=0
for _ in $(seq 1 40); do
  if ! kill -0 "$WORKER_PID" 2>/dev/null; then
    echo "Error: Python Scraper Worker berhenti mendadak saat startup."
    exit 1
  fi
  if "$PYTHON_BIN" -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${WORKER_PORT}/health', timeout=2)" >/dev/null 2>&1; then
    WORKER_READY=1
    break
  fi
  sleep 0.5
done

if [ "$WORKER_READY" -ne 1 ]; then
  echo "Error: Python Scraper Worker tidak merespons /health dalam 20 detik."
  exit 1
fi

if [ ! -f "$ROOT_DIR/apps/core/dist/index.js" ]; then
  echo "[Build] apps/core/dist/index.js belum ada, menjalankan pnpm -r build..."
  pnpm -r build
fi

echo "[3/3] Menjalankan Keigo Content Hub Core + Discord Bot..."
node "$ROOT_DIR/apps/core/dist/index.js" &
CORE_PID=$!
wait "$CORE_PID"
