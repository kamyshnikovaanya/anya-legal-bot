#!/usr/bin/env bash
# Разворачивает исходники бота, если их нет в рабочей копии.
# Источник: публичный архив source-bundle.json на ASSETS_URL.
# Нужен, чтобы репозиторий оставался лёгким, а код всегда был под рукой.
set -euo pipefail
. "$(dirname "$0")/common.sh"

if [ -f src/index.ts ]; then
  log "исходники уже в рабочей копии"
  exit 0
fi

log "исходников нет — беру архив с $ASSETS_URL"
tmp="$(mktemp -d)"
curl -fsSL "$ASSETS_URL/source-bundle.json" -o "$tmp/bundle.json"

bun -e '
const j = await Bun.file(process.argv[1]).json();
const b64 = j.tgz_b64 ?? j.archive_b64 ?? j.source_b64 ?? j.data;
if (!b64) { console.error("в бандле нет поля с архивом"); process.exit(1); }
await Bun.write(process.argv[2], Buffer.from(b64, "base64"));
' "$tmp/bundle.json" "$tmp/src.tgz"

tar xzf "$tmp/src.tgz" -C .
rm -rf "$tmp"
log "исходники развёрнуты: $(find src -type f | wc -l) файлов"
