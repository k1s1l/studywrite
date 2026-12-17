#!/usr/bin/env bash
# StudyWrite daily copy:
#   - database -> /opt/backups/studywrite/studywrite-YYYY-MM-DD_HHMM.dump (kept 30 days)
#     and sent to the first admin in Telegram (files up to 50 MB), so it survives losing the server;
#   - uploaded files and result photos -> /opt/backups/studywrite/uploads/ (mirror; deleted
#     files are kept there too).
# Restore a database copy:  see deploy/VPS.md, "Восстановление".
set -uo pipefail

NAME=studywrite
DIR="/opt/bots/$NAME"
OUT="/opt/backups/$NAME"
KEEP_DAYS=30
TELEGRAM_LIMIT=$((49 * 1024 * 1024))
dc() { docker compose -p "$NAME" -f "$DIR/compose.yaml" "$@"; }

mkdir -p "$OUT/uploads"
chmod 700 /opt/backups "$OUT"
FILE="$OUT/$NAME-$(date +%Y-%m-%d_%H%M).dump"

if dc exec -T db pg_dump -U studywrite -d studywrite -Fc > "$FILE" 2>/dev/null && [ -s "$FILE" ]; then
  chmod 600 "$FILE"
  echo "$(date '+%F %T') $NAME: saved $FILE ($(du -h "$FILE" | cut -f1))"
else
  rm -f "$FILE"; FILE=""
  echo "$(date '+%F %T') $NAME: DATABASE BACKUP FAILED" >&2
fi

VOL="$(docker volume inspect -f '{{.Mountpoint}}' "${NAME}_uploads" 2>/dev/null)"
if [ -n "$VOL" ] && [ -d "$VOL" ]; then
  rsync -a "$VOL"/ "$OUT/uploads"/ && echo "$(date '+%F %T') $NAME: uploads mirrored ($(du -sh "$OUT/uploads" | cut -f1))"
fi

TOKEN="$(grep -E '^BOT_TOKEN=' "$DIR/.env" | head -n1 | cut -d= -f2-)"
ADMIN="$(grep -E '^ADMIN_TELEGRAM_IDS=' "$DIR/.env" | head -n1 | cut -d= -f2- | cut -d, -f1 | tr -d ' ')"
if [ -n "$TOKEN" ] && [ -n "$ADMIN" ]; then
  if [ -z "$FILE" ]; then
    curl -sS -o /dev/null --max-time 60 --form-string "chat_id=$ADMIN" \
      --form-string "text=⚠️ Копия базы StudyWrite сегодня НЕ сделана. Проверь сервер: $DIR/backup.sh" \
      "https://api.telegram.org/bot$TOKEN/sendMessage"
  elif [ "$(stat -c %s "$FILE")" -le "$TELEGRAM_LIMIT" ]; then
    curl -sS -o /dev/null --max-time 300 --form-string "chat_id=$ADMIN" \
      --form-string "caption=💾 Копия базы StudyWrite за $(date '+%d.%m.%Y'). Сохрани файл — по нему всё восстанавливается." \
      -F "document=@$FILE" "https://api.telegram.org/bot$TOKEN/sendDocument" \
      && echo "$(date '+%F %T') $NAME: copy sent to Telegram"
  else
    curl -sS -o /dev/null --max-time 60 --form-string "chat_id=$ADMIN" \
      --form-string "text=💾 Копия базы StudyWrite сохранена на сервере ($(du -h "$FILE" | cut -f1)), в Telegram не влезла (>50 МБ)." \
      "https://api.telegram.org/bot$TOKEN/sendMessage"
  fi
fi

find "$OUT" -maxdepth 1 -name "$NAME-*.dump" -mtime +"$KEEP_DAYS" -delete
