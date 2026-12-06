#!/usr/bin/env bash
# Восстанавливает состояние бота из ветки bot-data в DATA_DIR.
# Ветка bot-data — отдельное хранилище: там лежит зашифрованный снимок базы.
# Скрипт ничего не пушит и ничего не перезаписывает в репозитории.
# Шаг в воркфлоу НИКОГДА не должен падать: сбой восстановления = старт с пустой базой,
# но зелёный job (данные подстрахует seed/bot-data) лучше красного.
#
# Поддерживаемые форматы снимка (определяются по сигнатуре, а не по расширению):
#   1) tar.gz  — снимки, которые делает scripts/save-data.sh;
#   2) «голый» файл базы SQLite (так был залит стартовый снимок);
#   3) несжатый tar.
# Раньше битый/неоднозначный снимок ронял шаг сообщением
# «tar: Error is not recoverable» (exit 2). Теперь снимок сначала проверяется
# (gzip -t / tar -t), распаковка идёт во временный каталог, результат проверяется
# (наличие файла базы + PRAGMA integrity_check), и любой сбой только пишется в лог.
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

# Диагностика: первые 16 байт файла + sha256.
describe_file() {
  local f="$1" label="$2"
  local size sig sha
  size="$(wc -c < "$f" 2>/dev/null || echo 0)"
  sig="$(head -c 16 "$f" 2>/dev/null | od -An -tx1 | tr -d ' \n')"
  if command -v sha256sum >/dev/null 2>&1; then
    sha="$(sha256sum "$f" 2>/dev/null | cut -d' ' -f1)"
  else
    sha="не посчитан (нет sha256sum)"
  fi
  log "$label: размер=$size байт, sha256=$sha, первые байты=$sig"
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
    describe_file "$snap" "снимок (зашифрован)"
    tmp="$DATA_DIR/.snapshot.restore"
    if decrypt_snapshot "$snap" "$tmp"; then
      log "снимок расшифрован, размер $(wc -c < "$tmp") байт, тип: $(file -b "$tmp" 2>/dev/null || echo 'не определён')"
      describe_file "$tmp" "снимок (расшифрован)"
      # Формат снимка может быть трёх видов:
      #  1) tar.gz (снимки, которые делает scripts/save-data.sh);
      #  2) «голый» файл базы SQLite (так был залит стартовый снимок);
      #  3) несжатый tar.
      sig="$(head -c 2 "$tmp" | od -An -tx1 | tr -d ' \n')"
      extracted=0
      work="$DATA_DIR/.restore-work"
      rm -rf "$work"; mkdir -p "$work"
      if [ "$sig" = "1f8b" ]; then
        log "формат: tar.gz — проверяю целостность потока gzip"
        if gzip -t "$tmp" 2>/dev/null; then
          log "gzip-поток целый, смотрю состав архива"
          tar_out="$(tar tzf "$tmp" 2>&1)"; tar_rc=$?
          echo "$tar_out" | sed 's/^/[tar-list] /'
          if [ "$tar_rc" -ne 0 ]; then
            log "tar не смог прочитать оглавление архива — пробую распаковать «как есть»"
          fi
          tar_out="$(tar xzf "$tmp" -C "$work" 2>&1)"; tar_rc=$?
          echo "$tar_out" | sed 's/^/[tar] /'
          if [ "$tar_rc" -ne 0 ]; then
            log "tar xzf вернул код $tar_rc — пробую gzip -dc | tar x"
            tar_out="$(gzip -dc "$tmp" 2>/dev/null | tar x -C "$work" 2>&1)"; tar_rc=$?
            echo "$tar_out" | sed 's/^/[tar] /'
            if [ "$tar_rc" -ne 0 ]; then
              log "распаковка не удалась (код $tar_rc) — старт с пустой базой"
            fi
          fi
        else
          log "gzip -t: поток битый — возможно, снимок обрезан при загрузке"
          # Аварийный вариант: внутри может быть целая база, вытащим её потоком.
          gzip -dc "$tmp" 2>/dev/null > "$work/stream.bin"
          if head -c 15 "$work/stream.bin" 2>/dev/null | grep -q "SQLite format 3"; then
            log "внутри потока нашлась целая база SQLite — использую её"
            cp -f "$work/stream.bin" "$work/legal-bot.sqlite"
          else
            log "поток не читается и базы внутри нет — старт с пустой базой"
          fi
        fi
      elif head -c 15 "$tmp" | grep -q "SQLite format 3"; then
        log "формат: голая база SQLite — копирую как legal-bot.sqlite"
        cp -f "$tmp" "$work/legal-bot.sqlite"
        extracted=1
      else
        log "неизвестный формат снимка (сигнатура $sig) — пробую tar без сжатия"
        tar_out="$(tar tf "$tmp" 2>&1)"; tar_rc=$?
        echo "$tar_out" | sed 's/^/[tar-list] /'
        tar_out="$(tar xf "$tmp" -C "$work" 2>&1)"; tar_rc=$?
        echo "$tar_out" | sed 's/^/[tar] /'
        if [ "$tar_rc" -ne 0 ]; then
          log "распаковать не удалось (код $tar_rc) — старт с пустой базой"
        fi
      fi
      rm -f "$tmp"

      # Ищем файл базы в распакованном дереве (может лежать во вложенном каталоге).
      found="$(find "$work" -maxdepth 3 -type f \( -name 'legal-bot.sqlite' -o -name '*.sqlite' \) 2>/dev/null | head -1)"
      if [ -n "$found" ]; then
        cp -f "$found" "$DATA_DIR/legal-bot.sqlite"
        extracted=1
        log "база найдена в архиве: $found"
      fi
      # Зашифрованный refresh-токен ФНС (AES-256-GCM, FNS_ENC_KEY) — тоже часть
      # снимка: возвращаем его в /data, чтобы «Мой налог» работал без нового входа.
      tok="$(find "$work" -maxdepth 3 -type f -name 'lknpd-token.enc' 2>/dev/null | head -1)"
      if [ -n "$tok" ]; then
        cp -f "$tok" "$DATA_DIR/lknpd-token.enc"
        chmod 600 "$DATA_DIR/lknpd-token.enc" 2>/dev/null || true
        log "токен ФНС восстановлен: $DATA_DIR/lknpd-token.enc"
      fi
      rm -rf "$work"

      if [ -f "$DATA_DIR/legal-bot.sqlite" ]; then
        log "база восстановлена: $(wc -c < "$DATA_DIR/legal-bot.sqlite") байт (распаковано: $extracted)"
        if command -v sqlite3 >/dev/null 2>&1; then
          check="$(sqlite3 "$DATA_DIR/legal-bot.sqlite" 'pragma integrity_check' 2>&1 | head -3)"
          log "проверка целостности базы: $check"
        fi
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

log "восстановление завершено (шаг никогда не роняет job)"
exit 0
