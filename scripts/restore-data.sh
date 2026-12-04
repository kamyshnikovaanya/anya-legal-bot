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

log "восстанавливаю данные из ветки $DATA_BRANCH (ключ задан: $([ -n "$DATA_ENC_KEY" ] && echo да || echo нет))"

if git clone --depth 1 --single-branch --branch "$DATA_BRANCH" "$(auth_repo_url)" "$BOT_DATA_REPO" 2>/dev/null; then
  log "ветка $DATA_BRANCH найдена, восстанавливаю данные"
  snap="$BOT_DATA_REPO/data/$SNAPSHOT_FILE"
  log "ищу снимок: $snap"
  if [ -f "$snap" ]; then
    log "снимок найден, размер $(wc -c < "$snap") байт"
    tmp="$DATA_DIR/.snapshot.restore"
    if decrypt_snapshot "$snap" "$tmp"; then
      log "снимок расшифрован, размер $(wc -c < "$tmp") байт, тип: $(file -b "$tmp" 2>/dev/null || echo 'не определён')"
      # Формат снимка может быть двух видов:
      #  1) tar-архив (снимки, которые делает scripts/save-data.sh);
      #  2) «голый» файл базы SQLite (так был залит стартовый снимок).
      # Определяем по сигнатуре и распаковываем соответственно.
      sig="$(head -c 2 "$tmp" | od -An -tx1 | tr -d ' \n')"
      if [ "$sig" = "1f8b" ]; then
        log "формат: tar.gz — распаковываю"
        if tar xzf "$tmp" -C "$DATA_DIR"; then
          log "распаковано, содержимое: $(ls -1 "$DATA_DIR" | tr '\n' ' ')"
        else
          log "tar-распаковка не удалась — старт с пустой базой"
        fi
      elif head -c 15 "$tmp" | grep -q "SQLite format 3"; then
        log "формат: голая база SQLite — копирую как legal-bot.sqlite"
        cp -f "$tmp" "$DATA_DIR/legal-bot.sqlite"
      else
        log "неизвестный формат снимка (сигнатура $sig) — пробую tar"
        if tar xzf "$tmp" -C "$DATA_DIR" 2>/dev/null; then
          log "распаковано как tar"
        else
          log "распаковать не удалось — старт с пустой базой"
        fi
      fi
      rm -f "$tmp"
      if [ -f "$DATA_DIR/legal-bot.sqlite" ]; then
        log "база восстановлена: $(wc -c < "$DATA_DIR/legal-bot.sqlite") байт"
      else
        log "внимание: legal-bot.sqlite не найден после восстановления"
      fi
    else
      log "снимок не расшифровался (проверь DATA_ENC_KEY) — старт с пустой базой"
    fi
  else
    log "в ветке $DATA_BRANCH нет файла data/$SNAPSHOT_FILE (что есть: $(ls -1 "$BOT_DATA_REPO" | tr '\n' ' ')) — старт с пустой базой"
  fi
else
  log "ветки $DATA_BRANCH нет — старт с пустой базой (первый запуск)"
fi
