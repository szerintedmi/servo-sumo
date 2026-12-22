#!/usr/bin/env bash
# Adds Servo Sumo to the VPS that CallSitter's bootstrap prepared (Docker, cloudflared, SSH). Safe to run again.
# Everything is separate from CallSitter: its bootstrap rewrites its own tunnel config and deploy key.
#   sudo ./bootstrap.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CONF=/etc/servo-sumo/deploy.conf
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
[[ $(id -u) == 0 ]] || die "run as root (sudo)"
for c in docker cloudflared; do command -v "$c" >/dev/null || die "$c is missing: run CallSitter's bootstrap first"; done

install -d -m 0700 /etc/servo-sumo
if [[ ! -f $CONF ]]; then
  install -m 0600 "$HERE/deploy.conf.example" "$CONF"
  install -m 0600 "$HERE/sumo.env.example" /etc/servo-sumo/sumo.env
  die "created $CONF and sumo.env: fill them in, then run this again"
fi
# shellcheck source=/dev/null
. "$CONF"
[[ -n ${DEPLOY_PUBKEY:-} && -n ${TUNNEL_ID:-} && -n ${PUBLIC_HOST:-} ]] || die "set DEPLOY_PUBKEY, TUNNEL_ID and PUBLIC_HOST in $CONF"
[[ -f /etc/cloudflared/$TUNNEL_ID.json ]] || die "put the tunnel's credentials in /etc/cloudflared/$TUNNEL_ID.json"
chmod 0600 "/etc/cloudflared/$TUNNEL_ID.json"

install -d -m 0755 /opt/servo-sumo
# 1000 is the image's `bun` user.
install -d -m 0750 -o 1000 -g 1000 /var/lib/servo-sumo /var/lib/servo-sumo/backups

id sumo-deploy >/dev/null 2>&1 || adduser --system --group --home /home/sumo-deploy --shell /bin/sh --disabled-password sumo-deploy
install -d -m 0700 -o sumo-deploy -g sumo-deploy /home/sumo-deploy/.ssh
printf 'restrict,command="/usr/local/bin/sumo-deploy-ssh" %s\n' "$DEPLOY_PUBKEY" >/home/sumo-deploy/.ssh/authorized_keys
chown sumo-deploy:sumo-deploy /home/sumo-deploy/.ssh/authorized_keys
chmod 0600 /home/sumo-deploy/.ssh/authorized_keys
install -m 0755 "$HERE/sumo-deploy" "$HERE/sumo-deploy-ssh" /usr/local/bin/
tmp=$(mktemp)
echo 'sumo-deploy ALL=(root) NOPASSWD: /usr/local/bin/sumo-deploy' >"$tmp"
visudo -cqf "$tmp" || die "sudoers rule failed validation"
install -m 0440 "$tmp" /etc/sudoers.d/sumo-deploy
rm -f "$tmp"

sed -e "s/__TUNNEL_ID__/$TUNNEL_ID/g" -e "s/__PUBLIC_HOST__/$PUBLIC_HOST/g" "$HERE/cloudflared.yml" >/etc/cloudflared/servo-sumo.yml
cloudflared tunnel --config /etc/cloudflared/servo-sumo.yml ingress validate
install -m 0644 "$HERE"/*.service "$HERE"/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now servo-sumo-tunnel.service servo-sumo-backup.timer
systemctl restart servo-sumo-tunnel.service
echo "Done. Deploys: ssh key for user sumo-deploy; status: sudo sumo-deploy status"
