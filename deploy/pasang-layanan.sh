#!/usr/bin/env bash
# Memasang layanan systemd untuk Billing Universal.
# Jalankan dari folder aplikasi:  sudo bash deploy/pasang-layanan.sh
#
# Variabel opsional (bisa diset sebelum menjalankan skrip):
#   APP_DIR=/opt/billing USER_APP=billing PORT_APP=3005 PASANG_CADDY=1 HOST_BILLING=billing.contoh.com
set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
USER_APP="${USER_APP:-$(stat -c '%U' "$APP_DIR" 2>/dev/null || echo root)}"
PORT_APP="${PORT_APP:-3005}"
NAMA_LAYANAN="${NAMA_LAYANAN:-billing}"
PASANG_CADDY="${PASANG_CADDY:-0}"
HOST_BILLING="${HOST_BILLING:-}"

if [ ! -f "$APP_DIR/server.js" ]; then
  echo "Folder aplikasi tidak dikenali (server.js tidak ditemukan di $APP_DIR)." >&2
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Node.js tidak ditemukan. Pasang Node 20/22 LTS lebih dulu." >&2
  exit 1
fi

VERSI_NODE="$(node -v | sed 's/^v//' | cut -d. -f1)"
if [ "$VERSI_NODE" -lt 20 ]; then
  echo "Node.js $(node -v) terlalu tua. Gunakan Node 20 atau 22 LTS." >&2
  exit 1
fi

echo "== Memasang layanan $NAMA_LAYANAN =="
echo "   folder aplikasi : $APP_DIR"
echo "   user            : $USER_APP"
echo "   port            : $PORT_APP"
echo "   node            : $NODE_BIN ($(node -v))"

if [ "$(id -u)" != "0" ]; then
  echo "Skrip ini perlu dijalankan dengan sudo." >&2
  exit 1
fi

UNIT="/etc/systemd/system/$NAMA_LAYANAN.service"
if [ -f "$UNIT" ]; then
  cp "$UNIT" "$UNIT.bak.$(date +%s)"
  echo "   satuan lama disimpan sebagai cadangan"
fi

cat > "$UNIT" <<EOF
[Unit]
Description=Billing Universal (aplikasi billing ISP)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER_APP
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=PORT=$PORT_APP
ExecStart=$NODE_BIN server.js
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$NAMA_LAYANAN"
systemctl restart "$NAMA_LAYANAN"
sleep 2
systemctl --no-pager --full status "$NAMA_LAYANAN" | head -12 || true

# Firewall (bila ufw aktif)
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow "$PORT_APP"/tcp || true
  [ "$PASANG_CADDY" = "1" ] && { ufw allow 80/tcp || true; ufw allow 443/tcp || true; }
  echo "   port dibuka di ufw"
fi

# Caddy opsional
if [ "$PASANG_CADDY" = "1" ] && command -v caddy >/dev/null 2>&1 && [ -n "$HOST_BILLING" ]; then
  TARGET=/etc/caddy/Caddyfile
  sed "s/billing.contoh.com/$HOST_BILLING/g; s/127.0.0.1:3005/127.0.0.1:$PORT_APP/g" \
    "$APP_DIR/deploy/Caddyfile" > /tmp/Caddyfile.billing
  if [ -f "$TARGET" ]; then cp "$TARGET" "$TARGET.bak.$(date +%s)"; fi
  cp /tmp/Caddyfile.billing "$TARGET"
  echo "   Caddyfile dipasang untuk $HOST_BILLING (jalankan: sudo systemctl reload caddy)"
fi

echo
echo "Selesai."
echo "  Cek status : sudo systemctl status $NAMA_LAYANAN"
echo "  Lihat log  : sudo journalctl -u $NAMA_LAYANAN -f"
echo "  Buka       : http://IP-SERVER:$PORT_APP/setup  (pemasangan pertama)"
