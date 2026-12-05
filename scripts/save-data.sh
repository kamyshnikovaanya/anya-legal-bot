#!/usr/bin/env bash
# Снимок состояния бота: DATA_DIR -> ветка bot-data.
# В ветку кладётся только зашифрованный снимок базы (данные клиентов не видны).
# Только обычный push (fast-forward). НИКОГДА не используется push --force:
# история ветки bot-data не переписывается.
#
# Дополнительно (диагностика, чтобы больше не ловить «tar: Error is not recoverable»):
#   — архив проверяется до шифрования (tar -t + gzip -t);
#   — после шифрования делается контрольное расшифрование и сверяется sha256;
#   — в лог пишутся размер, sha256 и состав архива.
set -uo pipefail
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

# Счётчики для лога.
counts() {
  if command -v sqlite3 >/dev/null 2>&1; then
    echo "заказов=$(sqlite3 "$1" 'select count(*) from orders' 2>/dev/null || echo '?'), kv=$(sqlite3 "$1" 'select count(*) from kv' 2>/dev/null || echo '?')"
  else
    echo "счётчики недоступны (нет sqlite3)"
  fi
}

# Страховка: пустую базу нельзя заливать в bot-data, иначе потеряются данные.
tables=""
if command -v sqlite3 >/dev/null 2>&1; then
  tables="$(sqlite3 "$tmp/legal-bot.sqlite" ".tables" 2>/dev/null || true)"
elif command -v bun >/dev/null 2>&1; then
  tables="$(bun -e 'import { Database } from "bun:sqlite";
    const d = new Database(process.argv[1]!, { readonly: true });
    const rows = d.query("select name from sqlite_master where type=\"table\"").all();
    console.log(rows.map((r: any) => r.name).join(" "));
    d.close();' "$tmp/legal-bot.sqlite" 2>/dev/null || true)"
fi
if [ -z "${tables// }" ]; then
  log "база пустая (нет таблиц) — снимок НЕ отправляю, чтобы не затереть данные"
  exit 0
fi
log "снимок базы: таблицы [$(echo "$tables" | tr '\n' ' ')], $(counts "$tmp/legal-bot.sqlite")"

# Refresh-токен ФНС кладём в снимок ТОЛЬКО в зашифрованном виде (fns_refresh_token.enc).
# Он и так зашифрован ключом FNS_ENC_KEY, а сам архив — ключом DATA_ENC_KEY.
# Это нужно, потому что ФНС ротирует токен: после перезапуска job'а
# бот должен продолжить с актуальным токеном, а не со старым секретом.
if [ -f "$DATA_DIR/fns_refresh_token.enc" ]; then
  cp -f "$DATA_DIR/fns_refresh_token.enc" "$tmp/fns_refresh_token.enc"
  log "в снимок добавлен зашифрованный refresh-токен ФНС ($(wc -c < "$tmp/fns_refresh_token.enc") байт)"
else
  log "файла $DATA_DIR/fns_refresh_token.enc нет — в снимок токен не попал"
fi

tar czf "$tmp/snapshot.tgz" -C "$tmp" legal-bot.sqlite $([ -f "$tmp/fns_refresh_token.enc" ] && echo fns_refresh_token.enc)
if [ ! -s "$tmp/snapshot.tgz" ]; then
  log "tar не собрал архив — снимок пропущен"
  exit 0
fi

# Проверка архива ДО шифрования: битый архив не должен уехать в ветку.
tar_list="$(tar tzf "$tmp/snapshot.tgz" 2>&1)"; tar_rc=$?
echo "$tar_list" | sed 's/^/[tar-list] /'
if [ "$tar_rc" -ne 0 ]; then
  log "tar tzf вернул код $tar_rc — архив битый, снимок НЕ отправляю"
  exit 0
fi
if ! gzip -t "$tmp/snapshot.tgz" 2>/dev/null; then
  log "gzip -t не прошёл — архив повреждён, снимок НЕ отправляю"
  exit 0
fi
if command -v sha256sum >/dev/null 2>&1; then
  log "архив готов: $(wc -c < "$tmp/snapshot.tgz") байт, sha256=$(sha256sum "$tmp/snapshot.tgz" | cut -d' ' -f1)"
else
  log "архив готов: $(wc -c < "$tmp/snapshot.tgz") байт (sha256 недоступен)"
fi

encrypt_file "$tmp/snapshot.tgz" "$tmp/$SNAPSHOT_FILE" || { log "шифрование не удалось — снимок пропущен"; exit 0; }

# Контрольное расшифрование: убеждаемся, что снимок читается обратно.
if command -v sha256sum >/dev/null 2>&1; then
  chk="$tmp/check.tgz"
  if decrypt_snapshot "$tmp/$SNAPSHOT_FILE" "$chk" && \
     [ "$(sha256sum "$chk" | cut -d' ' -f1)" = "$(sha256sum "$tmp/snapshot.tgz" | cut -d' ' -f1)" ]; then
    log "контрольное расшифрование OK — снимок самовосстановим"
  else
    log "контрольное расшифрование НЕ совпало — снимок НЕ отправляю"
    exit 0
  fi
fi

if [ "${DRY_RUN:-0}" = "1" ]; then
  log "режим проверки (DRY_RUN=1): снимок собран, шифрование OK, $(wc -c < "$tmp/$SNAPSHOT_FILE") байт — в ветку не отправляю"
  exit 0
fi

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
    log "снимок отправлен в $DATA_BRANCH ($(wc -c < "$BOT_DATA_REPO/data/$SNAPSHOT_FILE") байт, sha $(git rev-parse --short HEAD))"
    exit 0
  fi
  log "push отклонён (ветка обновилась или мелкий клон), повтор $attempt/3"
  git fetch --unshallow origin "$DATA_BRANCH" 2>/dev/null || true
  sleep 5
done

log "снимок НЕ отправлен после 3 попыток; данные остаются в $DATA_DIR до следующего снимка"
exit 0
