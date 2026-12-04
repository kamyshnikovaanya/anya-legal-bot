#!/usr/bin/env bash
# Общие настройки для скриптов данных.
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data}"
DATA_BRANCH="${DATA_BRANCH:-bot-data}"
BOT_DATA_REPO="${BOT_DATA_REPO:-${RUNNER_TEMP:-/tmp}/bot-data-repo}"

# URL репозитория с токеном (в логи не попадает).
auth_repo_url() {
  if [ -n "${GITHUB_TOKEN:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
    echo "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
  else
    echo "${REPO_URL:?задайте REPO_URL или GITHUB_REPOSITORY+GITHUB_TOKEN}"
  fi
}

log() { echo "[$(date -u +%H:%M:%S)] $*"; }
