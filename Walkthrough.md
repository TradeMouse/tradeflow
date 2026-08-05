# Walkthrough: Audit-adjusted next steps

## What shipped

Implemented the audit-adjusted Tradeflow next-steps plan on `cursor/cloud-agent-1785886399545-umko0`:

1. **R0 closeout evidence** — Sentry DSN injection into EAS via CI, go/no-go moved to CONDITIONAL-GO, first-upload docs reconciled, evidence index added. Full suite **374/374** on ship SHA. EAS submit + live Sentry event IDs remain operator-pending (no Play/EAS credentials in this environment).
2. **R1 pilot prep** — monitoring/recovery doc + onboarding recovery hint.
3. **R4 operational statuses** — `scheduled` / `in_progress` / `completed` / `needs_follow_up` with backend transition rules + mobile dispatch chips.
4. **R4 local reminders** — `expo-notifications` sync for upcoming `scheduledFor` and aged unsent `ready_for_review` jobs.
5. **R5 deposit first slice** — deposit metadata, `POST /api/jobs/:id/deposit` (Stripe Checkout or simulated), mobile request UI. No card data stored.

## Versions

- Root `0.1.42`
- Mobile `0.2.44` (Android `versionCode` 46, iOS `buildNumber` 41)

## Verification

```bash
npm --prefix apps/mobile ci
npm test
# 374 pass / 0 fail
```

## Operator follow-ups (R0)

1. Set GitHub secret `EXPO_PUBLIC_SENTRY_DSN`.
2. Run Android Release workflow / EAS submit; paste build + submit IDs into `docs/evidence/phase5/PHASE5_R0_RELEASE_CLOSEOUT_EVIDENCE.md`.
3. Confirm Play Console fields; attach one Sentry test event; flip checklist to full GO.
