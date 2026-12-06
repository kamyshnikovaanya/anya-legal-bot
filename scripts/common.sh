#!/usr/bin/env bash
# Общие настройки для скриптов репозитория юридического бота.
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data}"
DATA_BRANCH="${DATA_BRANCH:-bot-data}"
# Публичное хранилище ассетов (картинки, шрифты, база норм, архив исходников).
ASSETS_URL="${ASSETS_URL:-https://anya-legal-bot-assets.spru.site}"
# Ключ шифрования снимка данных (Actions Secret DATA_ENC_KEY).
DATA_ENC_KEY="${DATA_ENC_KEY:-}"
BOT_DATA_REPO="${BOT_DATA_REPO:-${RUNNER_TEMP:-/tmp}/bot-data-repo}"
SNAPSHOT_FILE="snapshot.enc"

# URL репозитория с токеном (в логи не попадает).
auth_repo_url() {
  if [ -n "${GITHUB_TOKEN:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
    echo "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
  else
    echo "${REPO_URL:?задайте REPO_URL или GITHUB_REPOSITORY+GITHUB_TOKEN}"
  fi
}

log() { echo "[$(date -u +%H:%M:%S)] $*"; }

# Расшифровать снимок в stdout-файл: decrypt_snapshot <вход> <выход>
decrypt_snapshot() {
  local src="$1" dst="$2"
  if [ -z "$DATA_ENC_KEY" ]; then
    log "DATA_ENC_KEY не задан — снимок расшифровать нельзя"
    return 1
  fi
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$src" -out "$dst" \
    -pass env:DATA_ENC_KEY
}

# Зашифровать файл: encrypt_file <вход> <выход>
encrypt_file() {
  local src="$1" dst="$2"
  if [ -z "$DATA_ENC_KEY" ]; then
    log "DATA_ENC_KEY не задан — снимок зашифровать нельзя"
    return 1
  fi
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$src" -out "$dst" \
    -pass env:DATA_ENC_KEY
}
