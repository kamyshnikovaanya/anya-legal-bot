#!/usr/bin/env bash
# Восстанавливает состояние бота из ветки bot-data в DATA_DIR.
# Ветка bot-data — отдельное хранилище: там лежит зашифрованный снимок базы.
# Скрипт ничего не пушит и ничего не перезаписывает в репозитории.
set -euo pipefail
. "$(dirname "$0")/common.sh"

mkdir -p "$DATA_DIR"

if [ -d "$BOT_DATA_REPO/.git" ]; then
  rm -rf "$BOT_DATA_REPO"
fi

if git clone --depth 1 --single-branch --branch "$DATA_BRANCH" "$(auth_repo_url)" "$BOT_DATA_REPO" 2>/dev/null; then
  log "ветка $DATA_BRANCH найдена, восстанавливаю данные"
  snap="$BOT_DATA_REPO/data/$SNAPSHOT_FILE"
  if [ -f "$snap" ]; then
    if decrypt_snapshot "$snap" "$DATA_DIR/snapshot.tgz"; then
      tar xzf "$DATA_DIR/snapshot.tgz" -C "$DATA_DIR"
      rm -f "$DATA_DIR/snapshot.tgz"
      log "база восстановлена: $(ls -la "$DATA_DIR/legal-bot.sqlite" 2>/dev/null | awk '{print $5}') байт"
    else
      log "снимок не расшифровался (проверь DATA_ENC_KEY) — старт с пустой базой"
    fi
  else
    log "в ветке $DATA_BRANCH нет снимка — старт с пустой базой"
  fi
else
  log "ветки $DATA_BRANCH нет — старт с пустой базой (первый запуск)"
fi
