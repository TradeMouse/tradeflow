# Slice C.1 Voice Contact Update Plan

Date: 2026-05-23
Scope: Android-first quick-draft flow after Slice C completion.

## Objective

Let a tradesperson correct basic customer contact details by voice during the existing quick-draft work order flow, while keeping every field editable before send.

## Current Baseline

- `Create Job` opens an immediate quick draft.
- The work order detail screen supports manual editing for customer name, phone, job location, trade, rate, summary, estimate items, follow-up, and customer message.
- Voice capture currently updates generated work details and preserves manually entered contact fields.
- Voice capture did not previously apply contact updates from extracted transcript content.

## Slice C.1 Scope

1. Allow structured extraction to return an optional `customer` object.
2. Support voice-derived updates for:
   - customer name
   - phone number
   - email address
   - job location/address
3. Merge only non-empty extracted contact fields into the current editable draft.
4. Preserve existing contact fields when extraction omits contact fields or returns blanks.
5. Keep final review editable before `Send Estimate`.

## Out of Scope

- iOS runtime evidence. iOS remains deferred until after Android rollout/release.
- Account/session auth. That remains Slice D.

## Implementation Plan

1. Extend shared structured-extraction validation to accept optional `customer.name`, `customer.phone`, `customer.email`, and `customer.address`.
2. Extend backend OpenAI structured-output schema and prompt instructions so providers can return spoken contact fields without hallucinating missing values.
3. Update mobile capture processing to merge extracted contact fields into the draft after transcription/extraction.
4. Add regression tests for:
   - optional contact fields accepted by extraction validation
   - backend provider pipeline preserving validated contact fields
   - mobile voice processing updating blank quick-draft contact fields
   - mobile voice processing preserving existing contact fields when extraction returns blanks or omits them
5. Update roadmap docs so Slice C.1 is tracked before Slice D.

## Acceptance Criteria

- Voice extraction can populate name, phone, email, and job location/address from a transcript.
- Blank or omitted extracted contact fields never erase manually entered contact data.
- The worker can still manually edit all contact fields before sending.
- Targeted automated tests pass.
- Android runtime QA evidence is captured before treating this as release-complete.

## Status

- Started: 2026-05-23.
- Automated implementation: completed 2026-05-23.
- Validation: `node --test tests\*.test.js` passed 135/135 after email addition; `npm run typecheck` passed; `npm run lint` passed; `git diff --check` passed with line-ending warnings only.
- Android runtime QA: executed 2026-05-23 and blocked by B-003 email persistence regression (`docs/evidence/phase5/PHASE5_SLICEC1_ANDROID_QA_REPORT.md`).
