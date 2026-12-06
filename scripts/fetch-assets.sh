#!/usr/bin/env bash
# Кладёт картинки, шрифты и базу норм в DATA_DIR.
# Источники (по приоритету):
#   1) ветка bot-data (восстанавливается restore-data.sh);
#   2) каталог assets/ в этом репозитории;
#   3) статическое хранилище ASSETS_URL (https://anya-legal-bot-assets.spru.site).
# Уже скачанные файлы не перезаписываются, если их контрольная сумма совпадает.
set -uo pipefail
. "$(dirname "$0")/common.sh"

ASSETS_URL="${ASSETS_URL:-https://anya-legal-bot-assets.spru.site}"
ASSETS_URL2="${ASSETS_URL2:-https://anya-legal-bot-assets2.spru.site}"
REPO_ASSETS="assets"
ITEMS="anna.jpg anna_bio.jpg anna_cut.png lawbase.json pool pool2 pool3 pool4 areas3d profile fonts"

mkdir -p "$DATA_DIR"

copy_from_repo() {
  [ -d "$REPO_ASSETS" ] || return 0
  for item in $ITEMS; do
    if [ -e "$REPO_ASSETS/$item" ] && [ ! -e "$DATA_DIR/$item" ]; then
      cp -a "$REPO_ASSETS/$item" "$DATA_DIR/$item" && log "из репозитория: $item"
    fi
  done
  # вырезка 3D-Анны для картинок (visual.ts ищет $DATA_DIR/anna_cut.png)
  if [ ! -f "$DATA_DIR/anna_cut.png" ] && [ -f "$REPO_ASSETS/anna_cut.png" ]; then
    cp "$REPO_ASSETS/anna_cut.png" "$DATA_DIR/anna_cut.png"
    log "из репозитория: anna_cut.png"
  fi
  # шрифт для PDF-чеков: receipt.ts ищет $DATA_DIR/DejaVuSans.ttf
  if [ ! -f "$DATA_DIR/DejaVuSans.ttf" ] && [ -f "$REPO_ASSETS/fonts/DejaVuSans.ttf" ]; then
    cp "$REPO_ASSETS/fonts/DejaVuSans.ttf" "$DATA_DIR/DejaVuSans.ttf"
    log "из репозитория: DejaVuSans.ttf (в $DATA_DIR)"
  fi
}

copy_from_repo

# Добираем из внешнего хранилища по манифесту: всё, чего нет или чья сумма устарела.
log "сверяю ассеты с манифестом $ASSETS_URL"
download_manifest() {
  base="$1"
  manifest="$(mktemp)"
  if curl -fsS "$base/manifest.json" -o "$manifest"; then
    python3 - "$manifest" "$base" "$DATA_DIR" <<'PY2'
import json, os, sys, hashlib, urllib.request, shutil
manifest, base, data_dir = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    files = json.load(open(manifest))["files"]
except Exception as e:
    print(f"[assets] манифест {base} не прочитан ({e}) — пропускаю")
    files = []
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
    print(f"[assets] {'скачан' if h == f.get('sha256') else 'КОНТРОЛЬНАЯ СУММА НЕ СОВПАЛА'} {rel}")
lb = os.path.join(data_dir, "lawbase.json")
if not os.path.exists(lb):
    try:
        urllib.request.urlretrieve(f"{base}/lawbase.json", lb)
        print("[assets] скачан lawbase.json")
    except Exception as e:
        print(f"[assets] lawbase.json недоступен ({e}) — бот стартует без базы норм")
src = os.path.join(data_dir, "fonts", "DejaVuSans.ttf")
dst = os.path.join(data_dir, "DejaVuSans.ttf")
if os.path.exists(src) and not os.path.exists(dst):
    shutil.copyfile(src, dst)
PY2
  else
    log "манифест не скачался ($base) — пропускаю этот источник"
  fi
  rm -f "$manifest"
}

download_manifest "$ASSETS_URL"
download_manifest "$ASSETS_URL2"

log "в $DATA_DIR: $(find "$DATA_DIR" -type f | wc -l) файл(ов)"
exit 0
