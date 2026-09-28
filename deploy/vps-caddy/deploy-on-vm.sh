#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${TRADEFLOW_DEPLOY_DIR:-/opt/tradeflow}"
BRANCH="${TRADEFLOW_DEPLOY_BRANCH:-main}"
COMPOSE_FILE="${TRADEFLOW_COMPOSE_FILE:-deploy/vps-caddy/docker-compose.yml}"
ENV_FILE="${TRADEFLOW_COMPOSE_ENV_FILE:-deploy/vps-caddy/.env}"
SKIP_PULL="${TRADEFLOW_DEPLOY_SKIP_PULL:-false}"
HEALTH_RETRIES="${TRADEFLOW_DEPLOY_HEALTH_RETRIES:-30}"
HEALTH_INTERVAL_SECONDS="${TRADEFLOW_DEPLOY_HEALTH_INTERVAL_SECONDS:-2}"

cd "${REPO_DIR}"
git config --global --add safe.directory "${REPO_DIR}"

printf 'Deploy user: '
whoami
id

ensure_github_known_host() {
  mkdir -p "${HOME}/.ssh"
  chmod 700 "${HOME}/.ssh"

  GITHUB_KNOWN_HOSTS="${HOME}/.ssh/tradeflow_github_known_hosts"
  rm -f "${GITHUB_KNOWN_HOSTS}"
  touch "${GITHUB_KNOWN_HOSTS}"
  chmod 600 "${GITHUB_KNOWN_HOSTS}"

  if ! command -v ssh-keyscan >/dev/null 2>&1; then
    echo "ssh-keyscan is required to trust github.com for git fetch." >&2
    exit 1
  fi

  if ! ssh-keyscan -T 5 -t rsa,ecdsa,ed25519 github.com >> "${GITHUB_KNOWN_HOSTS}" 2>/dev/null; then
    echo "Unable to add github.com to known_hosts." >&2
    exit 1
  fi

  export GIT_SSH_COMMAND="ssh -o UserKnownHostsFile=${GITHUB_KNOWN_HOSTS} -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes"
}

if [[ "${SKIP_PULL}" != "true" ]]; then
  ensure_github_known_host

  if [[ ! -w .git ]] || [[ -e .git/FETCH_HEAD && ! -w .git/FETCH_HEAD ]]; then
    echo "Tradeflow deploy checkout is not writable by the current VM user." >&2
    echo "Run a one-time ownership fix for ${REPO_DIR} using the deploy user that runs this script." >&2
    stat -c 'Checkout owner: %U:%G %n' "${REPO_DIR}" "${REPO_DIR}/.git" "${REPO_DIR}/.git/FETCH_HEAD" >&2 || true
    exit 1
  fi

  git fetch origin "${BRANCH}"
  git checkout "${BRANCH}"
  git pull --ff-only origin "${BRANCH}"
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "Missing ${ENV_FILE}. Create it from deploy/vps-caddy/.env.example on the VM." >&2
  exit 1
fi

read_env_value() {
  local key="$1"
  local raw
  raw="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d '=' -f 2- || true)"
  raw="${raw%%#*}"
  raw="${raw%\"}"
  raw="${raw#\"}"
  raw="${raw%\'}"
  raw="${raw#\'}"
  printf '%s' "${raw}"
}

ensure_host_directory() {
  local directory="$1"
  local label="$2"

  if [[ -z "${directory}" ]]; then
    echo "${label} resolved to an empty path." >&2
    exit 1
  fi

  if [[ "${directory}" != /* ]]; then
    echo "${label} must be an absolute host path; got ${directory}." >&2
    exit 1
  fi

  if [[ ! -d "${directory}" ]]; then
    if ! mkdir -p "${directory}" 2>/dev/null; then
      if command -v sudo >/dev/null 2>&1 && sudo -n mkdir -p "${directory}"; then
        :
      else
        echo "Could not create ${label} at ${directory}." >&2
        echo "Run: sudo mkdir -p ${directory}" >&2
        exit 1
      fi
    fi
  fi

  # Always normalize ownership to the container's `node` uid/gid (1000).
  # Previously we only chowned when the deploy user could not write the
  # directory; that skipped repair when the deploy user owned the dir but
  # existing jobs.json / WAL files were still root-owned from pre-USER-node
  # containers, which then failed every write after the unprivileged switch.
  if command -v sudo >/dev/null 2>&1; then
    sudo -n chown -R 1000:1000 "${directory}" >/dev/null 2>&1 || true
  elif [[ "$(id -u)" -eq 0 ]]; then
    chown -R 1000:1000 "${directory}" >/dev/null 2>&1 || true
  fi
}

describe_host_path() {
  local path="$1"
  local label="$2"

  if [[ -e "${path}" || -L "${path}" ]]; then
    ls -ld "${path}" >&2 || true
    stat -Lc "${label}: type=%F mode=%a owner=%U:%G size=%s path=%n" "${path}" >&2 || true
  else
    echo "${label}: missing (${path})" >&2
  fi
}

ensure_optional_regular_file() {
  local file_path="$1"
  local label="$2"

  if [[ -e "${file_path}" || -L "${file_path}" ]]; then
    if [[ ! -f "${file_path}" ]]; then
      echo "${label} must be a regular file when it exists: ${file_path}" >&2
      describe_host_path "${file_path}" "${label}"
      exit 1
    fi

    if [[ ! -r "${file_path}" ]]; then
      if command -v sudo >/dev/null 2>&1 && sudo -n test -r "${file_path}"; then
        echo "${label} is not readable by the deploy user but is readable through sudo: ${file_path}" >&2
      else
        echo "${label} exists but is not readable: ${file_path}" >&2
        describe_host_path "${file_path}" "${label}"
        exit 1
      fi
    fi
  fi
}

DATA_DIR="${TRADEFLOW_DATA_DIR:-$(read_env_value TRADEFLOW_DATA_DIR)}"
DATA_DIR="${DATA_DIR:-/var/lib/tradeflow}"
DATA_FILE="${TRADEFLOW_BACKEND_DATA_FILE:-$(read_env_value TRADEFLOW_BACKEND_DATA_FILE)}"
DATA_FILE="${DATA_FILE:-${DATA_DIR%/}/jobs.json}"
STORAGE_LOG_FILE="${TRADEFLOW_BACKEND_STORAGE_LOG_FILE:-$(read_env_value TRADEFLOW_BACKEND_STORAGE_LOG_FILE)}"
STORAGE_LOG_FILE="${STORAGE_LOG_FILE:-${DATA_FILE}.wal.jsonl}"

if [[ "${DATA_FILE}" == "${DATA_DIR}" ]] || [[ -d "${DATA_FILE}" ]]; then
  echo "TRADEFLOW_BACKEND_DATA_FILE must be a file path, not a directory: ${DATA_FILE}" >&2
  echo "Use: TRADEFLOW_BACKEND_DATA_FILE=${DATA_DIR%/}/jobs.json" >&2
  exit 1
fi

if [[ "${STORAGE_LOG_FILE}" == "${DATA_DIR}" ]] || [[ -d "${STORAGE_LOG_FILE}" ]]; then
  echo "TRADEFLOW_BACKEND_STORAGE_LOG_FILE must be a file path, not a directory: ${STORAGE_LOG_FILE}" >&2
  echo "Use: TRADEFLOW_BACKEND_STORAGE_LOG_FILE=${DATA_FILE}.wal.jsonl" >&2
  exit 1
fi

ensure_host_directory "${DATA_DIR}" "TRADEFLOW_DATA_DIR"
ensure_host_directory "$(dirname "${DATA_FILE}")" "TRADEFLOW_BACKEND_DATA_FILE parent directory"
ensure_host_directory "$(dirname "${STORAGE_LOG_FILE}")" "TRADEFLOW_BACKEND_STORAGE_LOG_FILE parent directory"
ensure_optional_regular_file "${DATA_FILE}" "TRADEFLOW_BACKEND_DATA_FILE"
ensure_optional_regular_file "${STORAGE_LOG_FILE}" "TRADEFLOW_BACKEND_STORAGE_LOG_FILE"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed or not on PATH." >&2
  exit 1
fi

DOCKER_COMPOSE_COMMAND=(docker)
if ! docker compose version >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1 && sudo -n docker compose version >/dev/null 2>&1; then
    DOCKER_COMPOSE_COMMAND=(sudo -n docker)
  else
    echo "Docker is installed, but the deploy user cannot access /var/run/docker.sock." >&2
    echo "Add the deploy user to the docker group or grant passwordless sudo for docker compose (for example via OS Admin Login)." >&2
    exit 1
  fi
fi

compose() {
  "${DOCKER_COMPOSE_COMMAND[@]}" compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
}

backend_health() {
  compose exec -T backend node -e "fetch('http://127.0.0.1:4180/health').then(async (res) => { const body = await res.text(); console.log(res.status); console.log(body); if (!res.ok) process.exit(1); }).catch((error) => { console.log('000'); console.log(JSON.stringify({ error: 'fetch_failed', code: error?.cause?.code || error?.code || 'unknown' })); process.exit(1); });"
}

backend_ready() {
  compose exec -T backend node -e "fetch('http://127.0.0.1:4180/health/ready').then(async (res) => { const body = await res.text(); console.log(res.status); console.log(body); if (!res.ok) process.exit(1); }).catch((error) => { console.log('000'); console.log(JSON.stringify({ error: 'fetch_failed', code: error?.cause?.code || error?.code || 'unknown' })); process.exit(1); });"
}

backend_storage_diagnostics() {
  compose exec -T backend node --input-type=module -e "
    import { readFile, stat } from 'node:fs/promises';
    const dataFile = process.env.TRADEFLOW_BACKEND_DATA_FILE || '/var/lib/tradeflow/jobs.json';
    const walFile = process.env.TRADEFLOW_BACKEND_STORAGE_LOG_FILE || dataFile + '.wal.jsonl';
    for (const [label, path] of [['dataFile', dataFile], ['walFile', walFile]]) {
      try {
        const info = await stat(path);
        const type = info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other';
        console.log(JSON.stringify({ label, path, type, mode: (info.mode & 0o777).toString(8), size: info.size }));
      } catch (error) {
        console.log(JSON.stringify({ label, path, statError: { code: error?.code || 'unknown', syscall: error?.syscall || 'unknown' } }));
      }

      try {
        await readFile(path);
        console.log(JSON.stringify({ label, path, read: 'ok' }));
      } catch (error) {
        console.log(JSON.stringify({ label, path, readError: { code: error?.code || 'unknown', syscall: error?.syscall || 'unknown', name: error?.name || 'Error' } }));
      }
    }
  "
}

printf 'Stopping existing Tradeflow backend and Caddy containers if present...\n'
compose down --remove-orphans

printf 'Starting Tradeflow API backend with Docker Compose...\n'
compose up -d --build --remove-orphans backend
compose ps backend

printf 'Waiting for backend /health/ready to pass...\n'
for attempt in $(seq 1 "${HEALTH_RETRIES}"); do
  if backend_ready; then
    printf 'Backend readiness check passed on attempt %s.\n' "${attempt}"
    printf 'Backend compatibility health signal (/health):\n'
    backend_health || true
    printf 'Starting Caddy after backend readiness passed...\n'
    compose up -d --build --remove-orphans caddy
    compose ps
    exit 0
  fi

  printf 'Backend readiness check failed on attempt %s/%s; retrying in %ss...\n' "${attempt}" "${HEALTH_RETRIES}" "${HEALTH_INTERVAL_SECONDS}" >&2
  sleep "${HEALTH_INTERVAL_SECONDS}"
done

printf 'Backend did not become ready. Compatibility health signal (/health):\n' >&2
backend_health >&2 || true
printf 'Backend storage diagnostics from inside the container:\n' >&2
backend_storage_diagnostics >&2 || true
printf 'Recent backend logs:\n' >&2
compose logs --tail=120 backend >&2
exit 1
