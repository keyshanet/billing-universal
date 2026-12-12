#!/usr/bin/env bash
# Cadangan harian database Billing Universal + retensi otomatis.
#
# Pakai: TUJUAN=/var/backups/billing SIMPAN=14 bash deploy/backup-harian.sh
# Simpan TUJUAN di LUAR folder aplikasi (supaya cadangan tidak ikut tercadang lagi).
set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
TUJUAN="${TUJUAN:-/var/backups/billing}"
SIMPAN="${SIMPAN:-14}"
DB="$APP_DIR/data/billing.db"

if [ ! -f "$DB" ]; then
  echo "Database tidak ditemukan di $DB" >&2
  exit 1
fi

mkdir -p "$TUJUAN"
STAMP="$(date +%F_%H%M%S)"
KELUAR="$TUJUAN/billing-$STAMP.db"

if command -v sqlite3 >/dev/null 2>&1; then
  # Aman dijalankan saat aplikasi sedang hidup
  sqlite3 "$DB" ".backup '$KELUAR'"
else
  # Cadangan sederhana (disarankan memasang sqlite3 untuk hasil yang konsisten)
  cp "$DB" "$KELUAR"
fi

# Berkas unggahan lokal (bila ada)
if [ -d "$APP_DIR/public/unggahan" ] && [ -n "$(ls -A "$APP_DIR/public/unggahan" 2>/dev/null)" ]; then
  tar -czf "$TUJUAN/unggahan-$STAMP.tar.gz" -C "$APP_DIR/public" unggahan
fi

# Uji integritas
if command -v sqlite3 >/dev/null 2>&1; then
  HASIL="$(sqlite3 "$KELUAR" 'PRAGMA integrity_check;')"
  echo "Integritas: $HASIL"
  [ "$HASIL" = "ok" ] || { echo "Cadangan rusak, dibatalkan." >&2; exit 1; }
fi

# Retensi: sisakan SIMPAN berkas terbaru
ls -1t "$TUJUAN"/billing-*.db 2>/dev/null | tail -n +$((SIMPAN + 1)) | xargs -r rm -f || true
ls -1t "$TUJUAN"/unggahan-*.tar.gz 2>/dev/null | tail -n +$((SIMPAN + 1)) | xargs -r rm -f || true

echo "Cadangan selesai: $KELUAR"
