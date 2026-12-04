#!/usr/bin/env bash
# Кладёт картинки, шрифты и базу норм в DATA_DIR.
# Источники (по приоритету):
#   1) ветка bot-data (восстанавливается restore-data.sh);
#   2) каталог assets/ в этом репозитории;
#   3) статическое хранилище ASSETS_URL (https://anya-legal-bot-assets.spru.site).
# Ничего не удаляет: уже скачанные файлы не перезаписываются.
set -uo pipefail
. "$(dirname "$0")/common.sh"

ASSETS_URL="${ASSETS_URL:-https://anya-legal-bot-assets.spru.site}"
REPO_ASSETS="assets"

need=0
for item in anna.jpg anna_bio.jpg pool pool2 areas3d profile fonts; do
  if [ ! -e "$DATA_DIR/$item" ]; then need=1; fi
done
if [ "$need" = "0" ]; then
  log "ассеты в $DATA_DIR уже на месте"
  exit 0
fi

mkdir -p "$DATA_DIR"

copy_from_repo() {
  [ -d "$REPO_ASSETS" ] || return 0
  for item in anna.jpg anna_bio.jpg pool pool2 areas3d profile fonts; do
    if [ -e "$REPO_ASSETS/$item" ] && [ ! -e "$DATA_DIR/$item" ]; then
      cp -a "$REPO_ASSETS/$item" "$DATA_DIR/$item" && log "из репозитория: $item"
    fi
  done
  # шрифт для PDF-чеков: receipt.ts ищет $DATA_DIR/DejaVuSans.ttf
  if [ ! -f "$DATA_DIR/DejaVuSans.ttf" ] && [ -f "$REPO_ASSETS/fonts/DejaVuSans.ttf" ]; then
    cp "$REPO_ASSETS/fonts/DejaVuSans.ttf" "$DATA_DIR/DejaVuSans.ttf"
    log "из репозитория: DejaVuSans.ttf (в $DATA_DIR)"
  fi
}

copy_from_repo

# Чего не хватило — добираем из внешнего хранилища по манифесту.
missing=0
for item in anna.jpg anna_bio.jpg pool pool2 areas3d profile fonts; do
  [ -e "$DATA_DIR/$item" ] || missing=1
done

if [ "$missing" = "1" ]; then
  log "часть ассетов отсутствует — беру из $ASSETS_URL"
  manifest=$(mktemp)
  if curl -fsS "$ASSETS_URL/manifest.json" -o "$manifest"; then
    python3 - "$manifest" "$ASSETS_URL" "$DATA_DIR" <<'PY'
import json, os, sys, hashlib, urllib.request
manifest, base, data_dir = sys.argv[1], sys.argv[2], sys.argv[3]
files = json.load(open(manifest))["files"]
for f in files:
    rel = f["path"]
    dest = os.path.join(data_dir, rel)
    if os.path.exists(dest):
        h0 = hashlib.sha256(open(dest, "rb").read()).hexdigest()
        if h0 == f.get("sha256"):
            continue
        print(f"[assets] устаревшая версия {rel} — обновляю")
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    try:
        urllib.request.urlretrieve(f"{base}/{rel}", dest)
    except Exception as e:
        print(f"[assets] не скачан {rel}: {e}")
        continue
    h = hashlib.sha256(open(dest, "rb").read()).hexdigest()
    if h != f.get("sha256"):
        print(f"[assets] КОНТРОЛЬНАЯ СУММА НЕ СОВПАЛА: {rel}")
    else:
        print(f"[assets] скачан {rel}")
# база норм lawbase.json — необязательный файл: если его нет, бот работает без него
lb = os.path.join(data_dir, "lawbase.json")
if not os.path.exists(lb):
    try:
        urllib.request.urlretrieve(f"{base}/lawbase.json", lb)
        print("[assets] скачан lawbase.json")
    except Exception as e:
        print(f"[assets] lawbase.json недоступен ({e}) — бот стартует без базы норм")
# шрифт для чеков
src = os.path.join(data_dir, "fonts", "DejaVuSans.ttf")
dst = os.path.join(data_dir, "DejaVuSans.ttf")
if os.path.exists(src) and not os.path.exists(dst):
    import shutil
    shutil.copyfile(src, dst)
PY
  else
    log "манифест не скачался ($ASSETS_URL) — продолжаю без внешних ассетов"
  fi
  rm -f "$manifest"
else
  log "все ассеты на месте"
fi

log "в $DATA_DIR: $(find "$DATA_DIR" -type f | wc -l) файл(ов)"
