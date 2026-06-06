#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${TRADEFLOW_DEPLOY_DIR:-/opt/tradeflow}"
BRANCH="${TRADEFLOW_DEPLOY_BRANCH:-main}"
COMPOSE_FILE="${TRADEFLOW_COMPOSE_FILE:-deploy/vps-caddy/docker-compose.yml}"
ENV_FILE="${TRADEFLOW_COMPOSE_ENV_FILE:-deploy/vps-caddy/.env}"
SKIP_PULL="${TRADEFLOW_DEPLOY_SKIP_PULL:-false}"

cd "${REPO_DIR}"

if [[ "${SKIP_PULL}" != "true" ]]; then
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

docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" up -d --build
docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" ps

docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T backend node -e "const res = await fetch('http://127.0.0.1:4180/health'); if (!res.ok) process.exit(1); console.log(await res.text());"
