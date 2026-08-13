# Twilio Live SMS Go-Live

Updated: 2026-08-13  
Scope: Operator checklist after A2P 10DLC **campaign approval** to send real customer-care SMS from Tradeflow.

Related:

- Registration paste copy: `docs/TWILIO_CAMPAIGN_REGISTRATION.md`
- Hosting: `docs/BACKEND_HOSTING_VPS_CADDY.md`
- Pilot monitoring: `docs/PHASE_R1_PILOT_STABILIZATION.md`

## Status snapshot (2026-08-13)

| Check | Result |
|-------|--------|
| Campaign registration | Approved (operator confirmed) |
| GitHub Pages consent / privacy / campaign-terms | Live voluntary (30923) language |
| `https://api.tradeflow-llc.com/health` | `200`; `deliveryReadiness.sms.configured=true`, `provider=twilio` |
| `https://api.tradeflow-llc.com/health/ready` | `200` |
| Delivery strict mode | `false` (`mode=fallback`) — keep until smoke is green, then enable |
| Backend-hosted `/sms-consent` | **Stale** (pre-30923 copy) — redeploy or point consent base URL at Pages |
| Live handset smoke (consent → SMS → STOP/HELP) | Pending operator |
| R0 EAS submit IDs + Sentry live event | Pending operator |

## A) Twilio console wiring

Do this in the Twilio Console for the approved Customer Care campaign:

1. Open **Messaging → Regulatory Compliance → Campaigns** (or Brand/Campaign view) and confirm status is **Approved**.
2. Attach the approved campaign to the **Messaging Service** (or phone number) used for outbound Tradeflow SMS.
3. Confirm the **From** number matches production `TRADEFLOW_SMS_TWILIO_FROM_NUMBER`.
4. Enable **STOP/HELP**:
   - Prefer Twilio Advanced Opt-Out defaults, **or**
   - Use the paste-ready replies in `docs/TWILIO_CAMPAIGN_REGISTRATION.md`.
5. Record offline (not in git): Campaign SID, Messaging Service SID, From number, Brand SID.

## B) Production backend config

Production already reports Twilio credentials present. Still confirm on the VPS:

```bash
# On the host (paths may vary)
cd /opt/tradeflow/deploy/vps-caddy
grep -E 'TRADEFLOW_SMS_TWILIO_|TRADEFLOW_SMS_CONSENT_|TRADEFLOW_DELIVERY_STRICT' .env
```

Required env (see `deploy/vps-caddy/.env.example`):

- `TRADEFLOW_SMS_TWILIO_ACCOUNT_SID`
- `TRADEFLOW_SMS_TWILIO_FROM_NUMBER`
- Auth: `TRADEFLOW_SMS_TWILIO_AUTH_TOKEN` **or** API key pair (`TRADEFLOW_SMS_TWILIO_API_KEY_SID` + `TRADEFLOW_SMS_TWILIO_API_KEY_SECRET`)
- `TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL` — set to Pages until backend redeploy ships new HTML:

```bash
TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL=https://trademouse.github.io/tradeflow/sms-consent
```

Verify:

```bash
curl -sS https://api.tradeflow-llc.com/health | jq '.deliveryReadiness'
curl -sS -o /dev/null -w "%{http_code}\n" https://api.tradeflow-llc.com/health/ready
```

Expect: `sms.configured=true`, `sms.provider=twilio`, ready `200`.

### Redeploy backend web pages

PR #37 updated `apps/web/sms-consent.html` (and related pages) on `main`, and GitHub Pages is current. The API container still serves older `/sms-consent` HTML until the next backend deploy.

After setting the consent base URL (or after redeploy):

```bash
# Prefer existing GitHub → GCP deploy workflow, or on the VM:
cd /opt/tradeflow/deploy/vps-caddy
./deploy-on-vm.sh   # or docker compose pull && docker compose up -d
curl -sS https://api.tradeflow-llc.com/sms-consent | grep -n "Text messaging is optional\|receiving service\|obtaining service" || true
```

Keep `TRADEFLOW_DELIVERY_STRICT_MODE=false` until section C passes. Then set `true` and re-check `/health/ready`.

## C) Live SMS smoke (one real handset)

Use a phone you control. Do **not** use production customer numbers for the first pass.

1. Confirm Pages copy still shows voluntary language:
   - https://trademouse.github.io/tradeflow/sms-consent
   - https://trademouse.github.io/tradeflow/privacy
   - https://trademouse.github.io/tradeflow/campaign-terms
2. Open the consent URL that the app/backend will actually send (Pages URL if `TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL` is set).
3. Opt in with the test mobile number → consent recorded.
4. In the Android Internal Testing app against `https://api.tradeflow-llc.com`:
   - Create job → voice/process/review → approve → **Send**
5. Confirm the handset receives the estimate SMS from the registered From number.
6. In job detail, confirm delivery metadata shows a real Twilio send (not `provider=simulated`).
7. Reply **STOP** → opt-out confirmation; reply **HELP** → help reply.
8. Optional: decline SMS path — send/estimate via email still works without SMS consent.

Record evidence (operator notes / screenshot links):

```text
SMOKE_DATE:
FROM_NUMBER:
TEST_TO_NUMBER:
CONSENT_URL_USED:
JOB_ID:
DELIVERY_PROVIDER:   # expect twilio
STOP_OK:
HELP_OK:
```

## D) Pilot handoff (R1)

Once smoke is green:

1. Brief pilots: new numbers get the **optional** consent link first; estimates can still go by email if they decline texts.
2. Watch daily for the first week (`docs/PHASE_R1_PILOT_STABILIZATION.md`):
   - send success / replay
   - consent-related send failures
   - Sentry crash-free sessions
3. File friction as runbook updates or `ToDo.md` backlog items.
4. Exit R1 SMS slice when one full pilot day has no P0 consent/send blockers.

## E) Parallel R0 leftovers

These do not block SMS smoke but still gate full store **GO**:

- Fill `EAS_BUILD_ID` / `EAS_SUBMIT_ID` / Play release in `docs/evidence/phase5/PHASE5_R0_RELEASE_CLOSEOUT_EVIDENCE.md`
- Capture one live Sentry event ID from Internal Testing
- Confirm Play Console fields on `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md`
- Confirm live `/health` + metrics before promote (SMS half already green as of 2026-08-13)

## Done when

- [ ] Campaign attached to the production From number / Messaging Service
- [ ] Consent links customers open show 30923 voluntary language
- [ ] Handset smoke: consent → Twilio SMS → STOP/HELP
- [ ] Delivery metadata shows Twilio, not simulated
- [ ] `TRADEFLOW_DELIVERY_STRICT_MODE=true` only after smoke
- [ ] Pilot briefed; R1 monitoring started
