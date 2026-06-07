# GitHub To Google Cloud VM Deployment

This runbook wires GitHub Actions to deploy the Tradeflow backend to a Google Cloud Compute Engine VM.

Use this path for the current Android pilot because the backend still uses file-backed persistence. Cloud Run should wait until backend persistence moves to Cloud SQL, Firestore, or another cloud-native durable store.

## Deployment Model

```text
push to main
  -> GitHub Actions
  -> Google Workload Identity Federation
  -> git archive + gcloud compute scp
  -> gcloud compute ssh
  -> /opt/tradeflow/deploy/vps-caddy/deploy-on-vm.sh
  -> docker compose up -d --build --remove-orphans backend caddy
  -> Caddy exposes HTTPS backend URL
```

The workflow does not store a Google service-account JSON key in GitHub. It uses short-lived credentials through GitHub OIDC and Google Workload Identity Federation.
The GitHub Actions deploy job packages the checked-out source on the runner, copies that snapshot to the VM, and then runs the VM script with `TRADEFLOW_DEPLOY_SKIP_PULL=true`, so the CI path does not depend on GitHub SSH connectivity from the VM.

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

Enable OS Login on the target VM so `gcloud compute ssh` does not need to write temporary SSH keys to instance metadata:

```bash
GCP_VM_NAME="tradeflow-backend-vm"

gcloud compute instances add-metadata "${GCP_VM_NAME}" \
  --project "${PROJECT_ID}" \
  --zone "${ZONE}" \
  --metadata enable-oslogin=TRUE
```

If the VM has an attached service account, OS Login also checks whether the SSH caller can act as that VM service account. Grant the deploy service account `roles/iam.serviceAccountUser` on the attached VM service account:

```bash
VM_SERVICE_ACCOUNT_EMAIL="$(gcloud compute instances describe "${GCP_VM_NAME}" \
  --project "${PROJECT_ID}" \
  --zone "${ZONE}" \
  --format="value(serviceAccounts[0].email)")"

if [ -n "${VM_SERVICE_ACCOUNT_EMAIL}" ]; then
  gcloud iam service-accounts add-iam-policy-binding "${VM_SERVICE_ACCOUNT_EMAIL}" \
    --project "${PROJECT_ID}" \
    --member "serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role "roles/iam.serviceAccountUser"
fi
```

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

The GitHub Actions workflow copies a fresh source snapshot to the VM and calls the script with `TRADEFLOW_DEPLOY_SKIP_PULL=true`, so it does not depend on the remote shell starting in `/opt/tradeflow` or on the VM reaching GitHub. If you run it manually over SSH, either `cd /opt/tradeflow` first or use the absolute path directly.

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

### SSH access fix for CI/CD deployments

If GitHub Actions fails with `User does not have iam.serviceAccounts.actAs permission on the instance's service account`, grant the deploy service account `roles/iam.serviceAccountUser` on the VM's attached service account:

```bash
VM_SERVICE_ACCOUNT_EMAIL="$(gcloud compute instances describe "${GCP_VM_NAME}" \
  --project "${PROJECT_ID}" \
  --zone "${ZONE}" \
  --format="value(serviceAccounts[0].email)")"

gcloud iam service-accounts add-iam-policy-binding "${VM_SERVICE_ACCOUNT_EMAIL}" \
  --project "${PROJECT_ID}" \
  --member "serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
  --role "roles/iam.serviceAccountUser"
```

If GitHub Actions fails with `Could not add SSH key to instance metadata` and `compute.instances.setMetadata`, the deploy service account is trying to use metadata-based SSH keys. The recommended fix is to enable OS Login with the commands in the one-time setup section above.

Do not grant broad metadata-write access by default. As a last resort, a role containing `compute.instances.setMetadata`, such as `roles/compute.instanceAdmin.v1`, lets `gcloud compute ssh` inject metadata keys, but that is broader than this deployment needs and weakens SSH key lifecycle control.

### Git checkout ownership fix for CI/CD deployments

If GitHub Actions reaches SSH and then fails with `error: cannot open '.git/FETCH_HEAD': Permission denied`, SSH is working. The OS Login deploy user cannot write the existing checkout under `/opt/tradeflow`; this usually happens when the repo was cloned, pulled, or repaired as another Linux user or with `sudo`.

Use the deploy workflow log to capture the printed `Deploy user` and `id` values, then run this one time on the VM as an admin:

```bash
TRADEFLOW_DEPLOY_DIR="/opt/tradeflow"
DEPLOY_USER="<deploy-user-from-workflow-log>"
DEPLOY_GROUP="<primary-group-from-id-output>"
sudo chown -R "${DEPLOY_USER}:${DEPLOY_GROUP}" "${TRADEFLOW_DEPLOY_DIR}"
```

If you are SSHed in as the same deploy user that GitHub Actions uses, this shorter form is safe:

```bash
sudo chown -R "$(id -u):$(id -g)" /opt/tradeflow
git config --global --add safe.directory /opt/tradeflow
```

Do not fix this with `sudo git pull`; it creates more root-owned Git files and the next CI deployment can fail the same way.

### GitHub host key bootstrap for CI/CD deployments

If the deploy script reaches `git fetch` and then fails with `Host key verification failed`, the VM user has not trusted `github.com` for that run yet, or a stale system-wide SSH host key is still being consulted. The deploy script now creates a fresh per-run known-hosts file under `~/.ssh/tradeflow_github_known_hosts`, seeds it with `ssh-keyscan`, and exports `GIT_SSH_COMMAND` with `GlobalKnownHostsFile=/dev/null` so the fetch does not depend on any preexisting SSH defaults or stale keys.

If you want to repair the VM manually, run:

```bash
mkdir -p ~/.ssh
chmod 700 ~/.ssh
rm -f ~/.ssh/tradeflow_github_known_hosts
ssh-keyscan -T 5 -t rsa,ecdsa,ed25519 github.com >> ~/.ssh/tradeflow_github_known_hosts
chmod 600 ~/.ssh/tradeflow_github_known_hosts
```

If the VM is in a restricted network that cannot reach `github.com`, the deploy still cannot complete. In that case, fix outbound access first or preseed the correct GitHub host keys during VM provisioning.
### Docker socket permission denied

If the deploy script reports `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock`, the VM login user can reach the VM but cannot access Docker directly. The script first tries `docker compose`, then `sudo -n docker compose` if passwordless sudo is available.

If neither path works, fix the VM user instead of changing the workflow:

```bash
sudo usermod -aG docker "$USER"
```

Then reconnect your SSH session so the new group membership takes effect. If you prefer sudo-based Docker access, grant OS Admin Login on the VM and keep the sudo policy narrow.

- `PERMISSION_DENIED` during auth: confirm the repository attribute condition and `roles/iam.workloadIdentityUser` binding.
- SSH fails: confirm OS Login is enabled, OS Login roles are granted to the deploy service account, `roles/iam.serviceAccountUser` is granted on the VM service account when applicable, and VM name/zone/project are correct.
- Docker socket permission denied: if the deploy script reports `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock`, either add the deploy user to the `docker` group and reconnect, or grant OS Admin Login so the script can fall back to `sudo -n docker compose` noninteractively.
- `.env` missing: create `deploy/vps-caddy/.env` on the VM from `.env.example`.
- App cannot connect from phone: use the Caddy HTTPS domain, not `localhost`, `127.0.0.1`, or `10.0.2.2`.

## References

- Workload Identity Federation: https://cloud.google.com/iam/docs/workload-identity-federation
- GitHub deployment pipeline auth: https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines
- Cloud Run filesystem persistence caveat: https://docs.cloud.google.com/run/docs/container-contract
- Cloud Storage volume limitations: https://docs.cloud.google.com/run/docs/configuring/services/cloud-storage-volume-mounts
