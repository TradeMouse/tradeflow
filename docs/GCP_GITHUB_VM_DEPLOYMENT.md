# GitHub To Google Cloud VM Deployment

This runbook wires GitHub Actions to deploy the Tradeflow backend to a Google Cloud Compute Engine VM.

Use this path for the current Android pilot because the backend still uses file-backed persistence. Cloud Run should wait until backend persistence moves to Cloud SQL, Firestore, or another cloud-native durable store.

## Deployment Model

```text
push to main
  -> GitHub Actions
  -> Google Workload Identity Federation
  -> gcloud compute ssh
  -> /opt/tradeflow/deploy/vps-caddy/deploy-on-vm.sh
  -> docker compose up -d --build --remove-orphans backend caddy
  -> Caddy exposes HTTPS backend URL
```

The workflow does not store a Google service-account JSON key in GitHub. It uses short-lived credentials through GitHub OIDC and Google Workload Identity Federation.

## Files

- `.github/workflows/deploy-backend-gcp-vm.yml` - GitHub Actions deploy workflow.
- `deploy/vps-caddy/deploy-on-vm.sh` - command run on the VM.
- `deploy/vps-caddy/docker-compose.yml` - backend + Caddy services.
- `deploy/vps-caddy/.env.example` - server-side environment template.
- `docs/BACKEND_HOSTING_VPS_CADDY.md` - base VM/Caddy hosting recipe.

## One-Time Google Cloud Setup

Replace these placeholders before running commands:

```bash
PROJECT_ID="your-gcp-project-id"
PROJECT_NUMBER="your-gcp-project-number"
REGION="us-central1"
ZONE="us-central1-a"
POOL_ID="github-actions"
PROVIDER_ID="github"
SERVICE_ACCOUNT_ID="tradeflow-github-deployer"
REPO="TradeMouse/tradeflow"
```

Enable required APIs:

```bash
gcloud services enable iamcredentials.googleapis.com compute.googleapis.com --project "${PROJECT_ID}"
```

Create the deploy service account:

```bash
gcloud iam service-accounts create "${SERVICE_ACCOUNT_ID}" \
  --project "${PROJECT_ID}" \
  --display-name "Tradeflow GitHub deployer"
```

Grant the service account enough VM access for `gcloud compute ssh` with OS Login:

```bash
SERVICE_ACCOUNT_EMAIL="${SERVICE_ACCOUNT_ID}@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member "serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
  --role "roles/compute.viewer"

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member "serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
  --role "roles/compute.osLogin"
```

If the deploy account must run Docker through `sudo`, use `roles/compute.osAdminLogin` instead of `roles/compute.osLogin`, then keep the VM sudoers/docker-group policy tight. Prefer adding the VM login user to the `docker` group and avoiding sudo in the workflow.

Create the Workload Identity Pool and Provider:

```bash
gcloud iam workload-identity-pools create "${POOL_ID}" \
  --project "${PROJECT_ID}" \
  --location "global" \
  --display-name "GitHub Actions"

gcloud iam workload-identity-pools providers create-oidc "${PROVIDER_ID}" \
  --project "${PROJECT_ID}" \
  --location "global" \
  --workload-identity-pool "${POOL_ID}" \
  --display-name "GitHub" \
  --issuer-uri "https://token.actions.githubusercontent.com" \
  --attribute-mapping "google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition "attribute.repository == '${REPO}'"
```

Allow that GitHub repository to impersonate the deploy service account:

```bash
gcloud iam service-accounts add-iam-policy-binding "${SERVICE_ACCOUNT_EMAIL}" \
  --project "${PROJECT_ID}" \
  --role "roles/iam.workloadIdentityUser" \
  --member "principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/attribute.repository/${REPO}"
```

The workload identity provider secret value is:

```text
projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/providers/PROVIDER_ID
```

## One-Time VM Setup

On the Compute Engine VM:

```bash
sudo mkdir -p /opt/tradeflow /var/lib/tradeflow
sudo chown -R "$USER:$USER" /opt/tradeflow /var/lib/tradeflow
cd /opt/tradeflow
git clone https://github.com/TradeMouse/tradeflow.git .
cd deploy/vps-caddy
cp .env.example .env
```

Edit `deploy/vps-caddy/.env` on the VM with real values. Keep this file on the VM only.

Verify Docker works from the same user that `gcloud compute ssh` uses, then run the deploy script. The script stops any existing Compose-managed backend/Caddy containers without deleting volumes, starts/recreates the API backend and Caddy services, waits for backend `/health`, prints `/health/ready`, and shows backend logs if API startup fails. The Compose backend service also has a Docker health check for `/health`, and Caddy waits for that health check before proxy startup.

```bash
docker compose version
cd /opt/tradeflow
deploy/vps-caddy/deploy-on-vm.sh
```

## GitHub Environment Secrets And Variables

The deploy workflow runs in the GitHub environment named `deployment`. Add these secrets in GitHub under `Settings -> Environments -> deployment -> Environment secrets`:

```text
GCP_PROJECT_ID=your-gcp-project-id
GCP_ZONE=us-central1-a
GCP_VM_NAME=tradeflow-backend-vm
GCP_WORKLOAD_IDENTITY_PROVIDER=projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/github-actions/providers/github
GCP_DEPLOY_SERVICE_ACCOUNT=tradeflow-github-deployer@your-gcp-project-id.iam.gserviceaccount.com
```

Optional environment variable:

```text
TRADEFLOW_DEPLOY_DIR=/opt/tradeflow
```

If you also keep repository-level copies of these secrets, the `deployment` environment can override them for this job. Environment protection rules, such as required reviewers, will gate the deploy job before Google Cloud authentication runs.

Do not add backend provider keys, auth tokens, or encryption keys to this workflow unless you intentionally change the deployment model. Runtime backend secrets live in `deploy/vps-caddy/.env` on the VM.

## Run The Deployment

The workflow runs automatically on `main` pushes that touch backend/deploy files. You can also run it manually from GitHub:

```text
Actions -> Deploy backend to GCP VM -> Run workflow
```

## Verify After Deploy

From your machine:

```bash
curl -i https://api.tradeflow-llc.com/health
curl -i https://api.tradeflow-llc.com/health/ready
```

From the mobile app on a physical Android device, set backend URL to your HTTPS domain, sign in, run connection check, then run the full job flow.

## Troubleshooting

- `PERMISSION_DENIED` during auth: confirm the repository attribute condition and `roles/iam.workloadIdentityUser` binding.
- SSH fails: confirm OS Login roles, VM name, zone, project, and that `gcloud compute ssh` works locally with the same service account policy.
- Docker fails on VM: confirm Docker Engine and Compose are installed and the deploy user can run Docker.
- `.env` missing: create `deploy/vps-caddy/.env` on the VM from `.env.example`.
- App cannot connect from phone: use the Caddy HTTPS domain, not `localhost`, `127.0.0.1`, or `10.0.2.2`.

## References

- Workload Identity Federation: https://cloud.google.com/iam/docs/workload-identity-federation
- GitHub deployment pipeline auth: https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines
- Cloud Run filesystem persistence caveat: https://docs.cloud.google.com/run/docs/container-contract
- Cloud Storage volume limitations: https://docs.cloud.google.com/run/docs/configuring/services/cloud-storage-volume-mounts
