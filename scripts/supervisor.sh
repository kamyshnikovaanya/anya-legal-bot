#!/usr/bin/env bash
# Supervisor: держит бота живым внутри одного job'а GitHub Actions.
#  — перезапускает бота при падении (с паузой);
#  — каждые 10 минут снимает состояние в ветку bot-data;
#  — заканчивает работу заранее (MAX_SECONDS), чтобы очередной запуск
#    workflow успел подхватить эстафету без простоя.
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

# Эстафета: один раз за запуск ставим следующий запуск workflow.
# Он встанет в очередь concurrency и стартует сразу, как завершится текущий.
# Второй раз за запуск не ставим — иначе цепочка раздвоится.
if [ -n "${GITHUB_REPOSITORY:-}" ] && command -v gh >/dev/null 2>&1; then
  (
    sleep $(( MAX_SECONDS - 1800 ))
    gh workflow run bot.yml --repo "$GITHUB_REPOSITORY" --ref "${GITHUB_REF_NAME:-main}" \
      || log "не удалось поставить следующий запуск — подхватит keepalive"
  ) &
  relay_pid=$!
fi

fast_fails=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  run_started=$(date +%s)
  log "запуск бота (long polling)"
  BOT_POLLING=1 bun src/index.ts &
  bot_pid=$!
  wait "$bot_pid"
  code=$?
  bot_pid=""
  uptime=$(( $(date +%s) - run_started ))
  log "бот завершился с кодом $code после ${uptime} с"

  if tail -n 200 bot.log | grep -q "409 Conflict"; then
    log "обнаружен 409: возможно, работает второй экземпляр — жду 60 с"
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

log "время job'а вышло — передаю эстафету следующему запуску"
exit 0
