#!/usr/bin/env bash
# Sky Builder Panel - VPS installer (Ubuntu / Debian / most Linux with systemd).
# Run as root:  curl -fsSL https://github.com/hellllllll334/v3/releases/download/builder-bot/install-vps.sh | bash
# Run it again any time to update. Your bots, schematics and password are kept.
set -euo pipefail
PORT="${SKY_PANEL_PORT:-4040}"
URL="https://github.com/hellllllll334/v3/releases/download/builder-bot/sky-builder-panel-linux-x64"
DIR=/opt/sky-builder-panel
DATA=/var/lib/sky-builder-panel

if [ "$(id -u)" -ne 0 ]; then echo "Run this as root (sudo bash)."; exit 1; fi
command -v systemctl >/dev/null || { echo "This VPS has no systemd; run the panel by hand with: sky-builder-panel --vps"; exit 1; }

echo "Downloading Sky Builder Panel..."
mkdir -p "$DIR"
curl -fsSL "$URL" -o "$DIR/sky-builder-panel.new"
chmod +x "$DIR/sky-builder-panel.new"
mv "$DIR/sky-builder-panel.new" "$DIR/sky-builder-panel"
ln -sf "$DIR/sky-builder-panel" /usr/local/bin/sky-builder-panel

id skypanel >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --create-home --shell /usr/sbin/nologin skypanel
mkdir -p "$DATA"; chown -R skypanel:skypanel "$DATA"

cat > /etc/systemd/system/sky-builder-panel.service <<UNIT
[Unit]
Description=Sky Builder Panel (6b6t builder bots)
After=network-online.target
Wants=network-online.target

[Service]
User=skypanel
Environment=SKY_PANEL_DATA=$DATA
Environment=SKY_PANEL_PORT=$PORT
ExecStart=$DIR/sky-builder-panel --vps
Restart=always
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT

NEWPW=""
if [ ! -f "$DATA/vps-auth.json" ]; then
  NEWPW=$(sudo -u skypanel env SKY_PANEL_DATA="$DATA" "$DIR/sky-builder-panel" --reset-password | head -1 | sed 's/^New panel password: //')
fi

systemctl daemon-reload
systemctl enable --now sky-builder-panel >/dev/null
systemctl restart sky-builder-panel

# Open the port if a firewall is on
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then ufw allow "$PORT/tcp" >/dev/null; fi
if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --add-port="$PORT/tcp" --permanent >/dev/null; firewall-cmd --reload >/dev/null; fi

IP=$(curl -fsS4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
RAM=$(awk '/MemTotal/ {printf "%d", $2/1024/1024 + 0.5}' /proc/meminfo)
echo
echo "=============================================="
echo " Sky Builder Panel is running on this VPS."
echo " Open:      https://$IP:$PORT"
if [ -n "$NEWPW" ]; then echo " Password:  $NEWPW   (write it down)"; else echo " Password:  unchanged (new one: sky-builder-panel-password)"; fi
echo " Your browser warns about the certificate the first time: Advanced -> Continue."
echo " RAM: ${RAM} GB (about 1 GB per 5 bots; 19 bots want 4 GB+)"
echo " Logs:      journalctl -u sky-builder-panel -f"
echo "=============================================="

cat > /usr/local/bin/sky-builder-panel-password <<PW
#!/usr/bin/env bash
sudo -u skypanel env SKY_PANEL_DATA=$DATA $DIR/sky-builder-panel --reset-password && systemctl restart sky-builder-panel
PW
chmod +x /usr/local/bin/sky-builder-panel-password
