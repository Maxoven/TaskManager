#!/usr/bin/env bash
# Программа сайта ecosana.club (приём публикаций и загрузок, /var/www/ecosanaclub-api) — в отдельном изолированном
# контейнере вместо pm2. Нужна для навыка «Сайты»: код этой программы может править помощник, и запускаться он
# должен так, чтобы не видеть ни сервер, ни чужие файлы. Root не нужен. Запускать на сервере: bash esc-api-container.sh
#   — gVisor (runsc), без прав, от пользователя deploy (файлы программы остаются его), видит только свою папку;
#   — сеть aiportal: из неё закрыт доступ к серверу и к другим контейнерам (см. setup-root.sh);
#   — порт тот же, 127.0.0.1:3002, поэтому настройки nginx не меняются.
# Вернуть как было: docker rm -f esc-api && cd /var/www/ecosanaclub-api && pm2 start server.js --name esc-api && pm2 save
set -euo pipefail
APP=${APP:-/var/www/ecosanaclub-api}
NAME=${NAME:-esc-api}
PORT=${PORT:-3002}
IMAGE=${IMAGE:-mirror.gcr.io/library/node:22-bookworm-slim}

start() {
  docker run -d --name "$NAME" --restart unless-stopped \
    --runtime runsc --network aiportal --user "$(id -u):$(id -g)" \
    --cap-drop ALL --security-opt no-new-privileges --memory 512m --pids-limit 256 --cpus 1 \
    --log-driver local --log-opt max-size=5m \
    -p "127.0.0.1:$PORT:3002" -v "$APP:/app" -w /app \
    -e NODE_ENV=production -e HOME=/tmp -e PORT=3002 -e TZ=Europe/Moscow \
    "$IMAGE" node server.js >/dev/null
}
answers() { for _ in $(seq 1 30); do curl -fs -o /dev/null "http://127.0.0.1:$PORT/api/posts" && return 0; sleep 1; done; return 1; }

if docker inspect "$NAME" >/dev/null 2>&1; then
  echo "Контейнер $NAME уже есть — пересоздаю"
  docker rm -f "$NAME" >/dev/null
fi
had_pm2=0
if pm2 describe "$NAME" >/dev/null 2>&1; then had_pm2=1; pm2 stop "$NAME" >/dev/null; fi

start
if answers; then
  [ "$had_pm2" = 1 ] && { pm2 delete "$NAME" >/dev/null; pm2 save >/dev/null; }
  echo "Готово: $NAME работает в изолированном контейнере и отвечает на 127.0.0.1:$PORT"
else
  echo "Программа в контейнере не ответила — возвращаю как было" >&2
  docker logs --tail 30 "$NAME" >&2 || true
  docker rm -f "$NAME" >/dev/null || true
  [ "$had_pm2" = 1 ] && pm2 restart "$NAME" >/dev/null
  exit 1
fi
