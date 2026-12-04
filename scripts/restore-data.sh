#!/usr/bin/env bash
# Восстанавливает состояние бота из ветки bot-data в DATA_DIR.
# Ветка bot-data — отдельное хранилище: там лежит зашифрованный снимок базы.
# Скрипт ничего не пушит и ничего не перезаписывает в репозитории.
# Шаг в воркфлоу НИКОГДА не должен падать: сбой восстановления = старт с пустой базой,
# но зелёный job (данные подстрахует seed/bot-data) лучше красного.
set -uo pipefail
. "$(dirname "$0")/common.sh"
# common.sh включает `set -e`; для этого шага падать нельзя — любой сбой = пустая база.
set +e

mkdir -p "$DATA_DIR"

if [ -d "$BOT_DATA_REPO/.git" ]; then
  rm -rf "$BOT_DATA_REPO"
fi

log "восстанавливаю данные из ветки $DATA_BRANCH (ключ задан: $([ -n "$DATA_ENC_KEY" ] && echo да || echo нет))"

# Счётчики, чтобы в логе было видно, что данные реально на месте.
db_stats() {
  local db="$1"
  if [ ! -f "$db" ]; then
    log "статистика: базы $db нет"
    return 0
  fi
  local orders kv msgs
  orders="$(sqlite3 "$db" 'select count(*) from orders' 2>/dev/null || echo '?')"
  kv="$(sqlite3 "$db" 'select count(*) from kv' 2>/dev/null || echo '?')"
  msgs="$(sqlite3 "$db" 'select count(*) from messages' 2>/dev/null || echo '?')"
  log "статистика базы: заказов=$orders, kv-записей=$kv, сообщений=$msgs"
}

clone_out="$(git clone --depth 1 --single-branch --branch "$DATA_BRANCH" "$(auth_repo_url)" "$BOT_DATA_REPO" 2>&1)"
clone_rc=$?
echo "$clone_out" | sed 's/^/[clone] /'
if [ "$clone_rc" -eq 0 ]; then
  log "ветка $DATA_BRANCH найдена, восстанавливаю данные"
  snap="$BOT_DATA_REPO/data/$SNAPSHOT_FILE"
  log "ищу снимок: $snap"
  if [ -f "$snap" ]; then
    log "снимок найден, размер $(wc -c < "$snap") байт"
    tmp="$DATA_DIR/.snapshot.restore"
    if decrypt_snapshot "$snap" "$tmp"; then
      log "снимок расшифрован, размер $(wc -c < "$tmp") байт, тип: $(file -b "$tmp" 2>/dev/null || echo 'не определён')"
      # Формат снимка может быть трёх видов:
      #  1) tar.gz (снимки, которые делает scripts/save-data.sh);
      #  2) «голый» файл базы SQLite (так был залит стартовый снимок);
      #  3) несжатый tar.
      sig="$(head -c 2 "$tmp" | od -An -tx1 | tr -d ' \n')"
      extracted=0
      if [ "$sig" = "1f8b" ]; then
        log "формат: tar.gz — распаковываю"
        tar_out="$(tar xzf "$tmp" -C "$DATA_DIR" 2>&1)"; tar_rc=$?
        echo "$tar_out" | sed 's/^/[tar] /'
        if [ "$tar_rc" -eq 0 ]; then
          extracted=1
        else
          log "tar xzf не сработал — пробую gzip -dc | tar x"
          tar_out="$(gzip -dc "$tmp" 2>/dev/null | tar x -C "$DATA_DIR" 2>&1)"; tar_rc=$?
          echo "$tar_out" | sed 's/^/[tar] /'
          if [ "$tar_rc" -eq 0 ]; then
            extracted=1
          else
            log "распаковка не удалась — старт с пустой базой"
          fi
        fi
      elif head -c 15 "$tmp" | grep -q "SQLite format 3"; then
        log "формат: голая база SQLite — копирую как legal-bot.sqlite"
        cp -f "$tmp" "$DATA_DIR/legal-bot.sqlite"
        extracted=1
      else
        log "неизвестный формат снимка (сигнатура $sig) — пробую tar без сжатия"
        tar_out="$(tar xf "$tmp" -C "$DATA_DIR" 2>&1)"; tar_rc=$?
        echo "$tar_out" | sed 's/^/[tar] /'
        if [ "$tar_rc" -eq 0 ]; then
          extracted=1
        else
          log "распаковать не удалось — старт с пустой базой"
        fi
      fi
      rm -f "$tmp"
      if [ -f "$DATA_DIR/legal-bot.sqlite" ]; then
        log "база восстановлена: $(wc -c < "$DATA_DIR/legal-bot.sqlite") байт (распаковано: $extracted)"
        db_stats "$DATA_DIR/legal-bot.sqlite"
      else
        log "внимание: legal-bot.sqlite не найден после восстановления"
      fi
    else
      log "снимок не расшифровался (проверь DATA_ENC_KEY) — старт с пустой базой"
    fi
  else
    log "в ветке $DATA_BRANCH нет файла data/$SNAPSHOT_FILE (что есть: $(ls -1 "$BOT_DATA_REPO" 2>/dev/null | tr '\n' ' ')) — старт с пустой базой"
  fi
else
  log "ветки $DATA_BRANCH нет — старт с пустой базой (первый запуск)"
fi

exit 0
