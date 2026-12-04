#!/usr/bin/env bash
# Восстановление состояния бота из ветки bot-data в DATA_DIR (обычно /data).
# Ничего не пушит и ничего не перезаписывает в самом репозитории:
# ветка bot-data клонируется в отдельную временную папку.
set -euo pipefail
. "$(dirname "$0")/common.sh"

mkdir -p "$DATA_DIR"

if [ -d "$BOT_DATA_REPO/.git" ]; then
  rm -rf "$BOT_DATA_REPO"
fi

if git clone --depth 1 --single-branch --branch "$DATA_BRANCH" "$(auth_repo_url)" "$BOT_DATA_REPO" 2>/dev/null; then
  log "ветка $DATA_BRANCH найдена, восстанавливаю данные"
  if [ -d "$BOT_DATA_REPO/data" ]; then
    cp -a "$BOT_DATA_REPO/data/." "$DATA_DIR/"
    log "восстановлено файлов: $(find "$DATA_DIR" -type f | wc -l)"
  else
    log "в ветке $DATA_BRANCH нет папки data — старт с пустыми данными"
  fi
else
  log "ветки $DATA_BRANCH нет — старт с пустыми данными (первый запуск)"
fi

# Шрифт для PDF-чеков: в образе приложения его может не быть в /data.
if [ ! -f "$DATA_DIR/DejaVuSans.ttf" ] && [ -f assets/DejaVuSans.ttf ]; then
  cp assets/DejaVuSans.ttf "$DATA_DIR/DejaVuSans.ttf"
  log "шрифт DejaVuSans.ttf скопирован в $DATA_DIR"
fi

# Картинки из репозитория — страховка, если в bot-data их нет.
for f in anna.jpg anna_bio.jpg; do
  [ -f "$DATA_DIR/$f" ] || cp "assets/$f" "$DATA_DIR/$f" 2>/dev/null || true
done

ls -la "$DATA_DIR" | head -30
