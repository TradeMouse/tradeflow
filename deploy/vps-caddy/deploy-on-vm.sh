#!/usr/bin/env bash
set -euo pipefail
# Test deploy trigger: safe no-op marker for GitHub Actions path-filter validation; last manual trigger 2026-06-06T13:10:23-07:00.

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
  touch "${HOME}/.ssh/known_hosts"
  chmod 600 "${HOME}/.ssh/known_hosts"

  if ssh-keygen -F github.com -f "${HOME}/.ssh/known_hosts" >/dev/null 2>&1; then
    return 0
  fi

  if ! command -v ssh-keyscan >/dev/null 2>&1; then
    echo "ssh-keyscan is required to trust github.com for git fetch." >&2
    exit 1
  fi

  if ! ssh-keyscan -t rsa,ecdsa,ed25519 github.com >> "${HOME}/.ssh/known_hosts" 2>/dev/null; then
    echo "Unable to add github.com to known_hosts." >&2
    exit 1
  fi
}

ensure_github_known_host
export GIT_SSH_COMMAND="ssh -o UserKnownHostsFile=${HOME}/.ssh/known_hosts -o StrictHostKeyChecking=accept-new"

if [[ "${SKIP_PULL}" != "true" ]]; then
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

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed or not on PATH." >&2
  exit 1
fi

docker compose version >/dev/null

compose() {
  docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" "$@"
}

backend_health() {
  compose exec -T backend node -e "const res = await fetch('http://127.0.0.1:4180/health'); const body = await res.text(); console.log(body); if (!res.ok) process.exit(1);"
}

backend_ready() {
  compose exec -T backend node -e "const res = await fetch('http://127.0.0.1:4180/health/ready'); const body = await res.text(); console.log(res.status); console.log(body);"
}

printf 'Stopping existing Tradeflow backend and Caddy containers if present...\n'
compose down --remove-orphans

printf 'Starting Tradeflow API backend and Caddy with Docker Compose...\n'
compose up -d --build --remove-orphans backend caddy
compose ps

printf 'Waiting for backend /health to pass...\n'
for attempt in $(seq 1 "${HEALTH_RETRIES}"); do
  if backend_health; then
    printf 'Backend health check passed on attempt %s.\n' "${attempt}"
    printf 'Backend readiness signal (/health/ready):\n'
    backend_ready || true
    exit 0
  fi

  printf 'Backend health check failed on attempt %s/%s; retrying in %ss...\n' "${attempt}" "${HEALTH_RETRIES}" "${HEALTH_INTERVAL_SECONDS}" >&2
  sleep "${HEALTH_INTERVAL_SECONDS}"
done

printf 'Backend did not become healthy. Recent backend logs:\n' >&2
compose logs --tail=120 backend >&2
exit 1
