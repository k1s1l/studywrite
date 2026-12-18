#!/usr/bin/env bash
# StudyWrite: install or update on the server (Ubuntu, run as root).
#
#   curl -fsSL https://raw.githubusercontent.com/k1s1l/studywrite/main/deploy/server/install.sh -o studywrite-install.sh
#   bash studywrite-install.sh
#
# Everything lives in /opt/bots/studywrite (next to other bots, not touching them):
#   .env         settings, typed here on the server, never leave it
#   compose.yaml bot + admin panel, its own PostgreSQL, Caddy (HTTPS on 80/443)
#   app/         code from GitHub, replaced on every update
# Running it again updates the code and keeps settings, database and files.
set -euo pipefail

REPO="k1s1l/studywrite"
BRANCH="${1:-main}"
NAME=studywrite
DIR="/opt/bots/$NAME"
[ "$(id -u)" = 0 ] || { echo "Run as root" >&2; exit 1; }

echo "== 1/6 Docker, curl, rsync, cron =="
if ! command -v docker >/dev/null 2>&1; then curl -fsSL https://get.docker.com | sh; fi
apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl rsync cron >/dev/null
systemctl enable --now cron >/dev/null 2>&1 || true

echo "== 2/6 Code ($REPO, $BRANCH) -> $DIR/app =="
mkdir -p "$DIR"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
curl -fsSL "https://api.github.com/repos/$REPO/tarball/$BRANCH" | tar -xz -C "$TMP"
SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -n1)"
[ -f "$SRC/deploy/server/compose.yaml" ] || { echo "deploy/server/compose.yaml not found in the download" >&2; exit 1; }
rm -rf "$DIR/app.new"; cp -a "$SRC" "$DIR/app.new"
rm -rf "$DIR/app"; mv "$DIR/app.new" "$DIR/app"
install -m 0644 "$DIR/app/deploy/server/compose.yaml" "$DIR/compose.yaml"
install -m 0755 "$DIR/app/deploy/server/backup.sh" "$DIR/backup.sh"
cd "$DIR"
dc() { docker compose -p "$NAME" -f "$DIR/compose.yaml" "$@"; }

echo "== 3/6 Settings (typed here, stay on this server) =="
if [ ! -f .env ]; then
  IP="$(hostname -I | awk '{print $1}')"
  DEFAULT_DOMAIN="$(echo "$IP" | tr . -).sslip.io"
  read -rp "BOT_TOKEN of the StudyWrite bot (from @BotFather): " BOT_TOKEN
  read -rp "ADMIN_TELEGRAM_IDS (your Telegram id, comma separated): " ADMIN_IDS
  read -rp "SUPPORT_USERNAME (Telegram @username for support, Enter to skip): " SUPPORT
  read -rp "Admin panel address [$DEFAULT_DOMAIN]: " DOMAIN
  DOMAIN="${DOMAIN:-$DEFAULT_DOMAIN}"
  read -rp "Handwriting website address [pocherk.$DOMAIN]: " SITE_DOMAIN
  SITE_DOMAIN="${SITE_DOMAIN:-pocherk.$DOMAIN}"
  read -rsp "Admin panel password (min 10 chars, Enter = generate): " ADMIN_PASSWORD; echo
  if [ -z "$ADMIN_PASSWORD" ]; then
    ADMIN_PASSWORD="Sw-$(head -c 9 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    SHOW_PASSWORD=1
  elif [ "${#ADMIN_PASSWORD}" -lt 10 ]; then
    echo "Password is shorter than 10 characters" >&2; exit 1
  fi
  RAND() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
  umask 077
  cat > .env <<ENV
BOT_TOKEN=${BOT_TOKEN}
ADMIN_TELEGRAM_IDS=${ADMIN_IDS}
SUPPORT_USERNAME=${SUPPORT}
DOMAIN=${DOMAIN}
SITE_DOMAIN=${SITE_DOMAIN}
ADMIN_PANEL_URL=https://${DOMAIN}
ADMIN_USERNAME=admin
ADMIN_PASSWORD_HASH=
JWT_SECRET=$(RAND 32)
POSTGRES_PASSWORD=$(RAND 24)
LOG_LEVEL=info
ENV
  NEW_ENV=1
else
  echo ".env already exists - keeping it"
  # added in a later version: the handwriting website address
  if ! grep -q '^SITE_DOMAIN=' .env; then
    echo "SITE_DOMAIN=pocherk.$(grep -E '^DOMAIN=' .env | cut -d= -f2-)" >> .env
    echo "Added SITE_DOMAIN to .env"
  fi
fi

echo "== 4/6 Building (a few minutes the first time) =="
dc build app
if [ -n "${NEW_ENV:-}" ]; then
  HASH="$(dc run --rm --no-deps -T -e PW="$ADMIN_PASSWORD" --entrypoint node app \
    -e "process.stdout.write(require('bcryptjs').hashSync(process.env.PW, 12))" </dev/null)"
  case "$HASH" in '$2'*) ;; *) echo "Could not create the password hash" >&2; rm -f .env; exit 1;; esac
  sed -i "s|^ADMIN_PASSWORD_HASH=.*|ADMIN_PASSWORD_HASH='${HASH}'|" .env
fi

echo "== 5/6 Starting: database, bot + panel, HTTPS =="
dc up -d --remove-orphans

echo "== 6/6 Daily copies at 04:40 (database + uploaded files) =="
( crontab -l 2>/dev/null | grep -v "$DIR/backup.sh" ; echo "40 4 * * * $DIR/backup.sh >> /var/log/studywrite-backup.log 2>&1" ) | crontab -

sleep 15
dc ps
echo
dc logs --tail=25 app
DOMAIN="$(grep -E '^DOMAIN=' .env | cut -d= -f2-)"
echo
SITE_DOMAIN="$(grep -E '^SITE_DOMAIN=' .env | cut -d= -f2-)"
echo "Done. Bot: open it in Telegram and press /start.  Admin panel: https://$DOMAIN  (login: admin)"
echo "Handwriting website: https://$SITE_DOMAIN"
if [ -n "${SHOW_PASSWORD:-}" ]; then
  echo "Admin panel password (shown once, save it): $ADMIN_PASSWORD"
fi
echo "Logs:    docker compose -p $NAME -f $DIR/compose.yaml logs -f app"
echo "Update:  bash studywrite-install.sh"
echo "Backup now: $DIR/backup.sh"
