#!/usr/bin/env bash
# Навык «Сайты» с прямой правкой — однократно, от root:
#   sudo bash sites-access.sh
# Папки сайтов подключаются в среду помощника (/sites/<сайт>). Помощник в среде — пользователь 2000, к которому шлюз
# добавляет группу своего пользователя (deploy). Здесь папки сайтов отдаются этой группе на запись:
#   - группа файлов и папок — основная группа deploy, права группы — чтение и запись;
#   - у папок setgid: новые файлы внутри остаются в этой группе, их может менять и шлюз (откат), и помощник.
# Владельцы файлов не меняются, nginx и программа сайта читают их, как раньше. Скрипт можно запускать повторно,
# например после того как файлы сайта выложили руками.
set -euo pipefail

APP_USER=deploy
SITES=(/var/www/vakulenko.club /var/www/ecosanaclub /var/www/ecosanaclub-api)

[ "$(id -u)" = 0 ] || { echo "Запустите от root: sudo bash $0" >&2; exit 1; }
GROUP=$(id -gn "$APP_USER")
GID=$(id -g "$APP_USER")

for d in "${SITES[@]}"; do
  if [ ! -d "$d" ]; then echo "  нет папки $d — пропускаю"; continue; fi
  chgrp -R -P "$GROUP" "$d"          # -P: по ссылкам не ходим
  chmod -R g+rwX "$d"
  find "$d" -type d -exec chmod g+s {} +
  echo "  $d: группа $GROUP, запись для группы"
done

# Проверка: в песочнице gVisor от имени помощника создать файл и папку и посмотреть, в какой они группе
d=${SITES[0]}
if [ -d "$d" ]; then
  out=$(docker run --rm --runtime=runsc --network none --user 2000:2000 --group-add "$GID" -v "$d:/site" \
    mirror.gcr.io/library/busybox:latest sh -c \
    'umask 002; touch /site/.aiportal-check && mkdir /site/.aiportal-check.d && touch /site/.aiportal-check.d/f && stat -c "%g %n" /site/.aiportal-check /site/.aiportal-check.d/f' 2>&1) || true
  rm -rf "$d/.aiportal-check" "$d/.aiportal-check.d"
  if echo "$out" | grep -q "^$GID .*aiportal-check.d/f"; then
    echo "  проверка: помощник пишет в папку сайта, новые файлы в группе $GROUP"
  else
    echo "  !!! проверка не прошла — пришлите вывод:"; echo "$out" | sed 's/^/      /'
  fi
fi
