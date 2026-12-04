#!/usr/bin/env bash
# Снимок состояния бота: DATA_DIR -> ветка bot-data.
# В ветку кладётся только зашифрованный снимок базы (данные клиентов не видны).
# Только обычный push (fast-forward). НИКОГДА не используется push --force:
# история ветки bot-data не переписывается.
set -euo pipefail
. "$(dirname "$0")/common.sh"

[ -d "$BOT_DATA_REPO/.git" ] || { log "нет клона $DATA_BRANCH — снимок пропущен"; exit 0; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

db="$DATA_DIR/legal-bot.sqlite"
if [ ! -f "$db" ]; then
  log "базы $db нет — снимок пропущен"
  exit 0
fi

# Согласованная копия базы (простое копирование файла может поймать WAL).
if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$db" ".backup '$tmp/legal-bot.sqlite'"
elif command -v bun >/dev/null 2>&1; then
  bun -e 'import { Database } from "bun:sqlite";
    const d = new Database(process.argv[1]!);
    d.run(`VACUUM INTO ${JSON.stringify(process.argv[2]!)}`);
    d.close();' "$db" "$tmp/legal-bot.sqlite"
else
  cp -f "$db" "$tmp/legal-bot.sqlite"
fi

if [ ! -s "$tmp/legal-bot.sqlite" ]; then
  log "не удалось сделать копию базы — снимок пропущен"
  exit 0
fi

# Страховка: пустую базу нельзя заливать в bot-data, иначе потеряются данные.
tables="$(sqlite3 "$tmp/legal-bot.sqlite" ".tables" 2>/dev/null || true)"
if [ -z "${tables// }" ]; then
  log "база пустая (нет таблиц) — снимок НЕ отправляю, чтобы не затереть данные"
  exit 0
fi

tar czf "$tmp/snapshot.tgz" -C "$tmp" legal-bot.sqlite
encrypt_file "$tmp/snapshot.tgz" "$tmp/$SNAPSHOT_FILE"

mkdir -p "$BOT_DATA_REPO/data"
cp -f "$tmp/$SNAPSHOT_FILE" "$BOT_DATA_REPO/data/$SNAPSHOT_FILE"

attempt=0
while [ $attempt -lt 3 ]; do
  attempt=$((attempt + 1))
  cd "$BOT_DATA_REPO"
  git fetch --depth 1 origin "$DATA_BRANCH" || true
  # временный клон: подгоняем его под удалённую ветку (чужую историю это не меняет)
  git reset --hard "origin/$DATA_BRANCH" >/dev/null 2>&1 || true
  cp -f "$tmp/$SNAPSHOT_FILE" "$BOT_DATA_REPO/data/$SNAPSHOT_FILE"
  git add -f "data/$SNAPSHOT_FILE"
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
  git fetch --unshallow origin "$DATA_BRANCH" 2>/dev/null || true
  sleep 5
done

log "снимок НЕ отправлен после 3 попыток; данные остаются в $DATA_DIR до следующего снимка"
exit 0
