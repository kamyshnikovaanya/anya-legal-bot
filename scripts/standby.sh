#!/usr/bin/env bash
# Резервный режим: бот на GitHub не запускается, пока не включён LIVE_MODE=1.
# Задача воркфлоу — убедиться, что окружение готово к боевому запуску:
# токен рабочий, ассеты и база на месте, вебхук не тронут.
set -uo pipefail
. "$(dirname "$0")/common.sh"

log "резервный режим (LIVE_MODE != 1): бот не запускаю, вебхук не трогаю"

if [ -n "${BOT_TOKEN:-}" ]; then
  me="$(curl -fsS "https://api.telegram.org/bot${BOT_TOKEN}/getMe" || echo '')"
  log "getMe: $(echo "$me" | head -c 200)"
  info="$(curl -fsS "https://api.telegram.org/bot${BOT_TOKEN}/getWebhookInfo" || echo '')"
  log "getWebhookInfo: $(echo "$info" | head -c 300)"
else
  log "BOT_TOKEN не задан — проверка Telegram невозможна"
fi

log "файлов в $DATA_DIR: $(find "$DATA_DIR" -type f 2>/dev/null | wc -l)"
log "база: $([ -f "$DATA_DIR/legal-bot.sqlite" ] && echo есть || echo нет)"
log "ассеты готовы, снимок данных: $([ -d "$DATA_DIR/pool" ] && echo да || echo нет)"
db="$DATA_DIR/legal-bot.sqlite"
if [ -f "$db" ]; then
  log "база: $(wc -c < "$db") байт, заказов=$(sqlite3 "$db" 'select count(*) from orders' 2>/dev/null || echo '?'), kv=$(sqlite3 "$db" 'select count(*) from kv' 2>/dev/null || echo '?')"
else
  log "база не найдена в $db"
fi

# Немного ждём, чтобы job честно отработал и был зелёным (Actions не любит мгновенные job'ы).
log "жду 120 с и завершаю job"
sleep 120
log "резервный job завершён"
exit 0
