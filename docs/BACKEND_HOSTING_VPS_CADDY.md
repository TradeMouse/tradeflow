# Backend Hosting: VPS + Caddy

This runbook hosts the Tradeflow backend as a long-lived Node service behind HTTPS.

Recommended production shape:

- VPS or container host with Docker Compose installed.
- Caddy terminates HTTPS and reverse-proxies to the backend container.
- Backend data lives on a persistent host-mounted volume.
- Secrets stay in a server-side `.env` file or host secret store, never in Git.
- Mobile physical devices use the public HTTPS URL. The Android emulator keeps using `http://10.0.2.2:4180` for local development only.

## Architecture

```mermaid
flowchart LR
  Phone["Android app"] -->|HTTPS| Caddy["Caddy reverse proxy"]
  Caddy -->|HTTP on private Docker network| Backend["Tradeflow backend :4180"]
  Backend --> Data["Persistent jobs.json + WAL"]
  Backend --> Providers["Deepgram + OpenAI"]
```

Caddy handles public TLS. The backend should not be exposed directly to the internet on port `4180`. The Compose backend service includes a Docker health check against `/health`, and Caddy waits for the API backend to become healthy before proxy startup.

## Files

Deployment templates live in:

- `deploy/vps-caddy/docker-compose.yml`
- `deploy/vps-caddy/Caddyfile`
- `deploy/vps-caddy/.env.example`
- `deploy/vps-caddy/deploy-on-vm.sh`
- `apps/backend/Dockerfile`

## Server Prerequisites

1. Point a DNS record such as `api.tradeflow-llc.com` at the VPS public IP.
2. Install Docker Engine and Docker Compose.
3. Open firewall ports `80` and `443` only for public web traffic.
4. Create a persistent data directory on the host:

```bash
sudo mkdir -p /var/lib/tradeflow
sudo chown -R 1000:1000 /var/lib/tradeflow
```

## Configure Environment

On the server, copy the template and fill real values:

```bash
cd /opt/tradeflow/deploy/vps-caddy
cp .env.example .env
```

Required production values:

```env
TRADEFLOW_DOMAIN=api.tradeflow-llc.com
TRADEFLOW_BACKEND_PORT=4180
TRADEFLOW_BACKEND_DATA_FILE=/var/lib/tradeflow/jobs.json
TRADEFLOW_BACKEND_STORAGE_MODE=journal
TRADEFLOW_BACKEND_STORAGE_LOG_FILE=/var/lib/tradeflow/jobs.json.wal.jsonl
TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=true
TRADEFLOW_PROVIDER_STRICT_MODE=true
TRADEFLOW_PROVIDER_URL_STRICT_MODE=true
TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP=false
TRADEFLOW_AUTH_TOKENS={"replace-with-long-random-token":{"orgId":"org-demo","userId":"pilot-admin"}}
TRADEFLOW_DEEPGRAM_API_KEY=replace-me
TRADEFLOW_OPENAI_API_KEY=replace-me
TRADEFLOW_BACKEND_ENCRYPTION_KEY=replace-with-stable-32-byte-minimum-secret
```

Keep `.env` on the host only. Do not commit it.

## Start The Backend

Prefer the deploy script (chowns the data volume to uid/gid `1000` and waits for `/health/ready`):

```bash
/opt/tradeflow/deploy/vps-caddy/deploy-on-vm.sh
```

Or, from the repository checkout on the server:

```bash
cd /opt/tradeflow/deploy/vps-caddy
docker compose --env-file .env up -d --build
```

The backend image entrypoint also chowns the mounted data/media/consent paths to `node` (1000) before dropping privileges, so a plain Compose restart still keeps durable writes working.

If `/health/ready` returns `503` with `persistence.reason=file_write_failed` after a manual restart, repair host ownership and restart:

```bash
sudo chown -R 1000:1000 /var/lib/tradeflow
cd /opt/tradeflow/deploy/vps-caddy
docker compose --env-file .env up -d --force-recreate backend
curl -i https://api.tradeflow-llc.com/health/ready
```

Check containers:

```bash
docker compose ps
docker compose logs -f backend
```

## Verify Public Readiness

Run these from any machine that can reach the domain:

```bash
curl -i https://api.tradeflow-llc.com/health
curl -i https://api.tradeflow-llc.com/health/ready
```

Expected result:

- `/health` returns `200`.
- `/health/ready` returns `200` when persistence and strict provider readiness are healthy.
- `/health/ready` returns `503` when strict production prerequisites are not satisfied.

Then verify authenticated API access:

```bash
curl -i https://api.tradeflow-llc.com/api/jobs \
  -H "Authorization: Bearer <token-from-secret-store>" \
  -H "x-tradeflow-org: org-demo"
```

## Mobile App Configuration

Use these backend URLs:

- Physical Android device: `https://api.tradeflow-llc.com`
- Android emulator with local backend: `http://10.0.2.2:4180`
- Desktop local browser/dev shell: `http://127.0.0.1:4180` or `http://localhost:4180`

The production/mobile path should be HTTPS. The app intentionally treats local loopback addresses as local-development exceptions.

## Runtime Validation

After configuring the app with the HTTPS backend URL:

1. Sign in with a token from `TRADEFLOW_AUTH_TOKENS`.
2. Run the connection check.
3. Create a quick job draft.
4. Record a voice note and process it.
5. Review and edit customer/scope/line-item fields.
6. Approve and send.
7. Confirm delivery metadata remains visible after send.


## GitHub Actions Deployment

After the VM is configured, GitHub can deploy backend changes automatically through Workload Identity Federation and `gcloud compute ssh`. The deploy script stops existing Compose-managed containers without deleting volumes, then starts the API backend and Caddy again.

Use `docs/GCP_GITHUB_VM_DEPLOYMENT.md` for the one-time Google Cloud IAM setup, required GitHub secrets, and the deployment workflow.

## Operations

Use existing backend operations scripts after the service is reachable:

```bash
npm run reliability:metrics-gate
npm run reliability:metrics-report
npm run provider:dry-run
```

Set `TRADEFLOW_METRICS_GATE_URL=https://api.tradeflow-llc.com/metrics` and the matching auth token/org when running metrics commands outside the container.

## What Not To Do

- Do not use `localhost`, `127.0.0.1`, or `10.0.2.2` for physical-device production use.
- Do not expose backend port `4180` directly to the public internet.
- Do not store job data on ephemeral container storage.
- Do not commit `.env`, service-account JSON, keystores, provider keys, auth tokens, or encryption keys.
- Do not enable insecure dev-token fallback outside local development.

## References

- Caddy reverse proxy quick start: https://caddyserver.com/docs/quick-starts/reverse-proxy
- Caddy `reverse_proxy` directive: https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
- Docker Compose volumes: https://docs.docker.com/reference/compose-file/volumes/
- Docker Compose environment variables: https://docs.docker.com/compose/environment-variables/
