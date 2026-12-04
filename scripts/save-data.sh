#!/usr/bin/env bash
# Снимок состояния бота: DATA_DIR -> ветка bot-data.
# Только обычный push (fast-forward). НИКОГДА не использует push --force
# и не переписывает историю ветки bot-data.
set -euo pipefail
. "$(dirname "$0")/common.sh"

[ -d "$BOT_DATA_REPO/.git" ] || { log "нет клона $DATA_BRANCH — снимок пропущен"; exit 0; }

# Кладёт актуальное состояние из DATA_DIR в рабочую копию ветки bot-data.
copy_snapshot() {
  mkdir -p "$BOT_DATA_REPO/data"

  # 1) Согласованная копия базы (WAL: простая копия файла может оказаться битой).
  local db="$DATA_DIR/legal-bot.sqlite"
  local tmpdb="$BOT_DATA_REPO/data/legal-bot.sqlite.tmp"
  if [ -f "$db" ]; then
    rm -f "$tmpdb"
    if command -v sqlite3 >/dev/null 2>&1; then
      sqlite3 "$db" ".backup '$tmpdb'"
    elif command -v bun >/dev/null 2>&1; then
      # согласованная копия без внешних утилит
      bun -e 'import { Database } from "bun:sqlite";
        const d = new Database(process.argv[1]!);
        d.run(`VACUUM INTO ${JSON.stringify(process.argv[2]!)}`);
        d.close();' "$db" "$tmpdb"
    fi
    if [ -s "$tmpdb" ]; then
      mv "$tmpdb" "$BOT_DATA_REPO/data/legal-bot.sqlite"
      rm -f "$BOT_DATA_REPO/data/legal-bot.sqlite-wal" "$BOT_DATA_REPO/data/legal-bot.sqlite-shm"
    else
      # запасной путь: копируем вместе с WAL и SHM
      rm -f "$tmpdb"
      for ext in "" "-wal" "-shm"; do
        [ -f "$db$ext" ] && cp -f "$db$ext" "$BOT_DATA_REPO/data/" || true
      done
    fi
  fi

  # 2) Картинки и прочие файлы состояния.
  for item in anna.jpg anna_bio.jpg pool areas3d profile areas; do
    if [ -e "$DATA_DIR/$item" ]; then
      rm -rf "$BOT_DATA_REPO/data/$item"
      cp -a "$DATA_DIR/$item" "$BOT_DATA_REPO/data/$item"
    fi
  done
}

attempt=0
while [ $attempt -lt 3 ]; do
  attempt=$((attempt + 1))
  cd "$BOT_DATA_REPO"
  git fetch --depth 1 origin "$DATA_BRANCH"
  # временный клон: подгоняем его под удалённую ветку (чужую историю это не меняет)
  git reset --hard "origin/$DATA_BRANCH" >/dev/null
  copy_snapshot
  git add -f data
  if git diff --cached --quiet; then
    log "данные не изменились, снимок не нужен"
    exit 0
  fi
  git -c user.name="legal-bot" -c user.email="legal-bot@users.noreply.github.com" \
    commit -m "data snapshot $(date -u +%Y-%m-%dT%H:%M:%SZ)" >/dev/null
  if git push origin "HEAD:$DATA_BRANCH"; then
    log "снимок отправлен в $DATA_BRANCH"
    exit 0
  fi
  log "push отклонён (ветка обновилась или мелкий клон), повтор $attempt/3"
  # если клон был shallow, а push из-за этого не прошёл — добираем историю
  git fetch --unshallow origin "$DATA_BRANCH" 2>/dev/null || true
  sleep 5
done

log "снимок НЕ отправлен после 3 попыток; данные остаются в $DATA_DIR до следующего снимка"
exit 0
