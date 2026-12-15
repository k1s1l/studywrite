# Запуск StudyWrite на VPS (Ubuntu 22.04/24.04)

1. **Закажите сервер**: Ubuntu 24.04, 2 vCPU / 4 ГБ (Hetzner CX22 или аналог). Добавьте свой SSH-ключ.
2. **Домен.** Либо направьте A-запись своего домена на IP сервера, либо используйте бесплатный `IP-С-ДЕФИСАМИ.sslip.io`
   (для IP 203.0.113.10 это `203-0-113-10.sslip.io`).
3. **Установите Docker** (на сервере):
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
4. **Скачайте проект и настройте:**
   ```bash
   git clone https://github.com/k1s1l/studywrite && cd studywrite
   cp deploy/.env.vps.example .env && nano .env
   ```
   Репозиторий приватный: клонируйте с токеном доступа GitHub или добавьте deploy-ключ.
5. **Запустите:**
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   docker compose -f docker-compose.prod.yml logs -f app
   ```
   В логах: «Админ-панель…» и «Бот запущен: @…». Панель — на `https://<DOMAIN>`.
6. **Обновление:**
   ```bash
   git pull && docker compose -f docker-compose.prod.yml up -d --build
   ```
7. **Резервная копия БД:**
   ```bash
   docker compose -f docker-compose.prod.yml exec -T db pg_dump -U studywrite studywrite | gzip > backup-$(date +%F).sql.gz
   ```
   Загруженные файлы лежат в томе `uploads` — копируйте и его.
8. **Файрвол:** откройте только 22, 80, 443 (`ufw allow 22,80,443/tcp && ufw enable`).
