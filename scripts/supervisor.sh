#!/usr/bin/env bash
# Supervisor: держит бота живым внутри одного job'а GitHub Actions.
#  — перезапускает бота при падении (с паузой);
#  — каждые SNAPSHOT_EVERY секунд снимает состояние в ветку bot-data;
#  — заканчивает работу заранее (MAX_SECONDS), чтобы следующий запуск
#    (по расписанию cron) подхватил эстафету без простоя.
set -uo pipefail
. "$(dirname "$0")/common.sh"

MAX_SECONDS="${MAX_SECONDS:-20700}"     # 5 ч 45 мин — запас до лимита job'а в 6 ч
SNAPSHOT_EVERY="${SNAPSHOT_EVERY:-600}" # 10 минут
MIN_UPTIME="${MIN_UPTIME:-30}"          # меньше — считаем падение «быстрым»
MAX_FAST_FAILS="${MAX_FAST_FAILS:-5}"

# Весь вывод — и в консоль Actions, и в bot.log (для проверки на 409).
exec > >(tee -a bot.log) 2>&1

started=$(date +%s)
deadline=$((started + MAX_SECONDS))
bot_pid=""

log "supervisor запущен, лимит job'а: ${MAX_SECONDS} с, снимок каждые ${SNAPSHOT_EVERY} с"
log "STANDBY_MODE=${STANDBY_MODE:-0} SKIP_DELETE_WEBHOOK=${SKIP_DELETE_WEBHOOK:-0} BOT_POLLING=${BOT_POLLING:-1}"

snapshot_loop() {
  while [ "$(date +%s)" -lt "$deadline" ]; do
    sleep "$SNAPSHOT_EVERY"
    bash scripts/save-data.sh || log "снимок завершился с ошибкой (не критично)"
  done
}

cleanup() {
  log "останавливаю бота, делаю финальный снимок"
  if [ -n "$bot_pid" ]; then
    kill "$bot_pid" 2>/dev/null || true
    wait "$bot_pid" 2>/dev/null || true
  fi
  kill "${snap_pid:-}" "${relay_pid:-}" 2>/dev/null || true
  bash scripts/save-data.sh || log "финальный снимок не отправлен"
  log "supervisor завершён"
}
trap cleanup EXIT

snapshot_loop &
snap_pid=$!

# Эстафета: поставить следующий запуск заранее.
# ВАЖНО: запуск, созданный через GITHUB_TOKEN, не порождает новых запусков
# (защита GitHub от рекурсии). Поэтому эстафетой служит cron в bot.yml,
# а этот шаг — только если задан личный токен GH_PAT.
if command -v gh >/dev/null 2>&1; then
  (
    sleep $(( MAX_SECONDS - 1800 ))
    if [ -n "${GH_PAT:-}" ]; then
      GH_TOKEN="$GH_PAT" gh workflow run bot.yml --repo "$GITHUB_REPOSITORY" --ref "${GITHUB_REF_NAME:-main}" \
        && log "следующий запуск bot.yml поставлен через GH_PAT" \
        || log "не удалось поставить следующий запуск через GH_PAT — подхватит расписание"
    else
      GH_TOKEN="${GITHUB_TOKEN:-}" gh workflow run bot.yml --repo "$GITHUB_REPOSITORY" --ref "${GITHUB_REF_NAME:-main}" \
        && log "следующий запуск bot.yml поставлен через GITHUB_TOKEN" \
        || log "GITHUB_TOKEN не может породить запуск — подхватит расписание cron"
    fi
  ) &
  relay_pid=$!
else
  log "gh не установлен — следующий запуск по расписанию cron в bot.yml"
fi

fast_fails=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  run_started=$(date +%s)
  log "запуск бота (long polling)"
  bun src/index.ts &
  bot_pid=$!
  TICK="${TICK_INTERVAL:-300}"
  (
    while kill -0 "$bot_pid" 2>/dev/null; do
      sleep "$TICK"
      kill -0 "$bot_pid" 2>/dev/null && log "бот жив, аптайм процесса $(( $(date +%s) - run_started )) с"
    done
  ) &
  tick_pid=$!
  wait "$bot_pid"
  code=$?
  bot_pid=""
  kill "${tick_pid:-}" 2>/dev/null || true
  uptime=$(( $(date +%s) - run_started ))
  log "бот завершился с кодом $code после ${uptime} с"

  # 409 Conflict = работает второй экземпляр или вебхук не снят.
  # Это не ошибка: ждём и пробуем снова.
  if tail -n 200 bot.log | grep -q "409"; then
    log "в логах есть 409 Conflict (вебхук активен или второй инстанс) — жду 60 с"
    sleep 60
  fi

  if [ "$uptime" -lt "$MIN_UPTIME" ]; then
    fast_fails=$((fast_fails + 1))
    log "быстрое падение подряд: $fast_fails/$MAX_FAST_FAILS"
    if [ "$fast_fails" -ge "$MAX_FAST_FAILS" ]; then
      log "слишком много быстрых падений — выхожу, чтобы job стал красным"
      exit 1
    fi
    sleep $((10 * fast_fails))
  else
    fast_fails=0
    sleep 5
  fi
done

log "время job'а вышло — передаю эстафету следующему запуску по расписанию"
exit 0
