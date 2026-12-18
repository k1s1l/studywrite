# StudyWrite на своём сервере (Contabo и любой Ubuntu-VPS)

StudyWrite ставится рядом с другими ботами и их не трогает:

| Что | Где |
|---|---|
| Код, настройки | `/opt/bots/studywrite` (`app/`, `.env`, `compose.yaml`) |
| База | свой PostgreSQL в Docker, проект `studywrite` (отдельно от баз других ботов) |
| Файлы заказов и фото | том `studywrite_uploads` |
| Админ-панель | `https://<IP-с-дефисами>.sslip.io` (или свой домен), Caddy на портах 80/443 |
| Сайт «Ваш почерк» | `https://pocherk.<IP-с-дефисами>.sslip.io` (или свой домен в `SITE_DOMAIN`) |
| Копии | каждый день в 04:40: база → `/opt/backups/studywrite/` (30 дней) + файл в Telegram первому админу; файлы → `/opt/backups/studywrite/uploads/` |

## Установка (и обновление — та же команда)

Перед первой установкой **остановите бота на Render** (Suspend у веб-сервиса): один токен не может
работать в двух местах сразу.

На сервере под `root`:

```bash
curl -fsSL https://raw.githubusercontent.com/k1s1l/studywrite/main/deploy/server/install.sh -o studywrite-install.sh && bash studywrite-install.sh
```

Скрипт спросит токен бота, ваш Telegram id, @username поддержки, адрес панели (Enter — бесплатный
`sslip.io`) и пароль панели (Enter — сгенерирует и покажет один раз). Всё это остаётся в
`/opt/bots/studywrite/.env` на сервере. Повторный запуск обновляет код, настройки и данные сохраняются.

## Полезные команды

```bash
cd /opt/bots/studywrite
docker compose -p studywrite -f compose.yaml logs -f app      # логи
docker compose -p studywrite -f compose.yaml restart app      # перезапуск
./backup.sh                                                   # копия прямо сейчас
```

## Восстановление базы из копии

```bash
cd /opt/bots/studywrite
docker compose -p studywrite -f compose.yaml stop app
docker compose -p studywrite -f compose.yaml cp /путь/к/studywrite-ДАТА.dump db:/tmp/restore.dump
docker compose -p studywrite -f compose.yaml exec -T db pg_restore -U studywrite -d studywrite --clean --if-exists --no-owner /tmp/restore.dump
docker compose -p studywrite -f compose.yaml start app
```

Файлы: `rsync -a /opt/backups/studywrite/uploads/ "$(docker volume inspect -f '{{.Mountpoint}}' studywrite_uploads)"/`

## Если у вас свой домен

Направьте A-записи доменов на IP сервера, поменяйте в `.env` строки `DOMAIN=`, `SITE_DOMAIN=` и `ADMIN_PANEL_URL=https://…`,
затем `docker compose -p studywrite -f compose.yaml up -d`.

---

Отдельный сервер только под StudyWrite: можно и проще — `docker-compose.prod.yml` в корне репозитория
(`cp deploy/.env.vps.example .env`, заполнить, `docker compose -f docker-compose.prod.yml up -d --build`).
