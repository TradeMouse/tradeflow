#!/bin/sh
# Ensure host-mounted persistence paths are writable by the unprivileged
# `node` user (uid/gid 1000), then drop privileges before starting the API.
# Plain `docker compose restart` / `up` skips deploy-on-vm.sh's host chown;
# without this entrypoint, USER node then fails every durable write with
# file_write_failed and /health/ready returns 503.
set -eu

DATA_FILE="${TRADEFLOW_BACKEND_DATA_FILE:-/var/lib/tradeflow/jobs.json}"
WAL_FILE="${TRADEFLOW_BACKEND_STORAGE_LOG_FILE:-${DATA_FILE}.wal.jsonl}"
CONSENT_FILE="${TRADEFLOW_BACKEND_SMS_CONSENT_FILE:-${DATA_FILE}.sms-consents.json}"
SESSION_FILE="${TRADEFLOW_AUTH_SESSION_FILE:-${DATA_FILE}.sessions.json}"
MEDIA_DIR="${TRADEFLOW_BACKEND_MEDIA_DIR:-}"

if [ -z "${MEDIA_DIR}" ]; then
  MEDIA_DIR="$(dirname "${DATA_FILE}")/media"
fi

ensure_owned_path() {
  target="$1"
  if [ -z "${target}" ]; then
    return 0
  fi

  parent="$(dirname "${target}")"
  mkdir -p "${parent}" 2>/dev/null || true
  if [ -e "${target}" ] || [ -L "${target}" ]; then
    chown -R node:node "${target}" 2>/dev/null || true
  fi
  chown -R node:node "${parent}" 2>/dev/null || true
}

if [ "$(id -u)" = "0" ]; then
  ensure_owned_path "${DATA_FILE}"
  ensure_owned_path "${WAL_FILE}"
  ensure_owned_path "${CONSENT_FILE}"
  ensure_owned_path "${SESSION_FILE}"
  mkdir -p "${MEDIA_DIR}" 2>/dev/null || true
  chown -R node:node "${MEDIA_DIR}" 2>/dev/null || true

  exec su-exec node:node "$@"
fi

exec "$@"
