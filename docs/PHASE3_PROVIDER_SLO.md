# PHASE 3 PROVIDER SLO PLAN

Updated: 2026-05-16
Scope: Deepgram transcription and OpenAI structured extraction provider reliability/latency targets for `C:\Users\Nick\Documents\tradeflow`.

## 1) SLI definitions

- Transcription success SLI: ratio of `POST /api/providers/transcribe` calls that return `200` with `meta.source=provider` and `meta.usedFallback=false`.
- Extraction success SLI: ratio of `POST /api/providers/extract` calls that return `200` with `meta.source=provider` and `meta.usedFallback=false`.
- Transcription latency SLI: p95 response time for successful provider-path transcription calls.
- Extraction latency SLI: p95 response time for successful provider-path extraction calls.

## 2) Targets

Canary gate targets (immediate rollout control):

- Success rate target: `>=95%` on both endpoints.
- Transcription p95 target: `<=3000ms`.
- Extraction p95 target: `<=5000ms`.

Production SLO targets (steady-state objective):

- Success rate target: `>=99.0%` on both endpoints over rolling 30 days.
- Transcription p95 target: `<=2500ms` over rolling 30 days.
- Extraction p95 target: `<=4500ms` over rolling 30 days.

## 3) Error budget policy

- Availability error budget for production SLO (`99.0%`): `1.0%` failed provider-path requests per rolling 30-day window.
- Release guardrail:
  - If projected burn exceeds the monthly error budget, pause new rollout scope.
  - Prioritize reliability fixes before enabling additional strict-mode traffic.
- Incident trigger alignment:
  - Keep existing rollback trigger from rollout checklist: canary success below `95%` over 5 minutes.

## 4) Measurement command

Use the live probe script with a representative speech sample:

```powershell
# Repo root
$env:TRADEFLOW_PROVIDER_SLO_AUDIO_FILE="C:\path\to\speech-sample.wav"
npm run provider:slo-probe
```

Optional overrides:

```powershell
$env:TRADEFLOW_PROVIDER_SLO_AUDIO_FILE="C:\path\to\speech-sample.wav"
$env:TRADEFLOW_PROVIDER_SLO_SAMPLE_SIZE="40"
$env:TRADEFLOW_PROVIDER_SLO_SUCCESS_RATE_TARGET="0.99"
$env:TRADEFLOW_PROVIDER_SLO_TRANSCRIBE_P95_MS="2500"
$env:TRADEFLOW_PROVIDER_SLO_EXTRACT_P95_MS="4500"
npm run provider:slo-probe
```

Probe script path:

- `apps/backend/scripts/provider-slo-probe.mjs`

## 5) Baseline evidence snapshot (2026-05-16)

From strict-mode live canary probe (`3` samples each):

- Transcription: success `3/3`, min `128.19ms`, p50 `154.18ms`, p95 `480.77ms`, avg `254.38ms`.
- Extraction: success `3/3`, min `1924.64ms`, p50 `1999.63ms`, p95 `2029.68ms`, avg `1984.65ms`.

Interpretation:

- Current baseline passes the canary gate targets.
- Additional larger sample runs are still required before production SLO sign-off.

## 6) Sign-off evidence run (2026-05-16)

Probe command context:

- `TRADEFLOW_PROVIDER_SLO_SAMPLE_SIZE=40`
- `TRADEFLOW_PROVIDER_SLO_SUCCESS_RATE_TARGET=0.95`
- `TRADEFLOW_PROVIDER_SLO_TRANSCRIBE_P95_MS=3000`
- `TRADEFLOW_PROVIDER_SLO_EXTRACT_P95_MS=5000`
- strict rollout posture enabled (`NODE_ENV=production`, `TRADEFLOW_PROVIDER_STRICT_MODE=true`, URL policy strict + allowlist)

Results:

- Transcription: success `40/40` (`100%`), min `94.55ms`, p50 `111.24ms`, p95 `1187.04ms`, max `1217.84ms`, avg `252.46ms`.
- Extraction: success `40/40` (`100%`), min `1722.42ms`, p50 `2104.42ms`, p95 `2810.61ms`, max `3689.04ms`, avg `2194.06ms`.

Target assessment:

- Canary gate targets: `PASS`
- Production SLO targets (`99%` success, transcribe p95 `<=2500ms`, extract p95 `<=4500ms`): `PASS` for this sample run.
