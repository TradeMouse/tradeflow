# Phase R1 Pilot Stabilization Monitoring

Updated: 2026-08-13  
Scope: First Internal Testing / pilot cycle after R0 closeout evidence is attached.

Live SMS: after campaign approval, complete `docs/TWILIO_LIVE_SMS_GO_LIVE.md` before treating Twilio send as pilot-ready.

## Goals

- Confirm pilots can create → capture → review → send without developer help.
- Catch crash, provider, send, and setup regressions early.
- Convert support notes into backlog items or runbook updates.

## Metrics to watch (daily for first week, then 2–3×/week)

| Signal | Source | Alert if |
|--------|--------|----------|
| Crash-free sessions | Sentry (`play-internal`) | Drop vs prior day or new fatal spike |
| Provider fallback rate | Backend `/metrics` + reliability scripts | Rising fallback share or strict-mode readiness false |
| Send success / replay | Backend send metrics | Sustained send failure or 503 persistence blocks |
| Setup / auth errors | In-app diagnostics + Sentry breadcrumbs | Repeat access-code or backend URL failures |
| Offline queue conflicts | Mobile conflict UI / support notes | Same conflict recurring across devices |

Commands (backend host):

```bash
npm run reliability:metrics-report
npm run reliability:metrics-trend
npm run reliability:metrics-gate
```

## First-run recovery expectations

Pilots should be able to recover without Slack/dev help when:

1. Access code fails — re-check org code; sign out/sign in from settings.
2. Backend unreachable — confirm managed backend; only admins change advanced backend URL.
3. Send fails — retry from job detail; if consent requested, complete the **optional** SMS consent link first (or use email). Declining texts must not block non-SMS estimate delivery.
4. Offline conflict — use clear-conflict / retry actions on the affected job.

Onboarding copy now points pilots at settings recovery when setup fails after the first job.

## Support note intake

For each pilot issue capture:

- Device model / Android version
- App version + versionCode
- Job ID (if any)
- Exact user-facing message
- Whether retry recovered without reinstall

File outcomes either as:

- Runbook update under `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`, or
- Backlog task in `ToDo.md` with owner `coder` / `tester` / `security`.

## Exit criteria for R1

- At least one full pilot day with no P0 setup blockers.
- No breached provider/send thresholds in reliability reports.
- Crash reporting receiving events for the Internal Testing build.
- Open issues triaged into backlog or closed with runbook notes.
