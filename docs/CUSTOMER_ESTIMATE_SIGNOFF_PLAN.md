# Customer Estimate Sign-Off Plan

Updated: 2026-06-17
Scope: Post-initial-release enhancement for customer approval of an estimate after it is sent.

## Objective

Add a customer-facing sign-off step so a sent estimate can be reviewed and accepted by the customer before the job is treated as fully authorized.

## Current Implementation

The sign-off flow is now implemented in the current codebase:

- Backend sends tokenized approval links and stores only hashed approval metadata on the job record.
- Customer approval is handled by a mobile-friendly public page at `apps/web/signoff.html`, served from `/signoff` with a legacy `/customer-signoff` compatibility alias.
- Worker UI shows sign-off state through the delivery metadata card.
- Backend and UI regression tests cover the lookup, approval, and status display paths.

Follow-up work should focus on security review, release notes, and any deployment/configuration hardening that is still needed for production rollout.

## Why This Matters

- Gives the customer a clear approval moment instead of relying on a phone call or informal reply.
- Creates a stronger audit trail for estimate acceptance.
- Sets up a cleaner handoff for follow-up work such as deposits, scheduling, and job start.
- Keeps the current worker-side approve/send flow intact.

## Current Starting Point

Tradeflow already supports:

- Quick draft creation.
- Worker review and edit of customer, contact, scope, estimate, and message fields.
- Worker-side approve/send with persisted delivery metadata.
- Backend auth, org scoping, and job state enforcement.

This feature adds a customer approval layer after the estimate is sent.

## Recommended Product Flow

1. Worker reviews the estimate and taps approve/send.
2. Tradeflow sends the estimate with a secure customer sign-off link.
3. Customer opens a simple mobile-friendly approval page.
4. Customer reviews the estimate, optionally adds a note, and signs off.
5. Tradeflow records the approval event and updates the job status.
6. Worker can see that the estimate was signed off, when it happened, and how it was approved.

## Recommended Status Model

Use a separate customer-approval state instead of reusing worker approval:

- `draft`
- `ready_for_review`
- `approved`
- `sent`
- `customer_viewed`
- `customer_signed_off`
- `closed`

This keeps worker approval and customer approval distinct.

## MVP Scope

The first version should include:

- A unique, expiring sign-off token per estimate.
- A customer-facing approval page that works on mobile browsers.
- A single action to approve the estimate.
- An optional note field for customer comments.
- Backend persistence of sign-off timestamp and approval metadata.
- A visible sign-off badge in the worker UI.

## Out Of Scope For MVP

- Full legal e-signature compliance framework.
- Complex contract generation.
- Multi-party approval chains.
- Advanced negotiation or redlining tools.

## Backend Changes

- Add a public or semi-public sign-off endpoint that accepts a token.
- Store a hashed sign-off token, expiry, and approval status on the job or related record.
- Record approval metadata:
  - approved timestamp
  - approved by name
  - approval note
  - estimate version/hash
  - delivery channel used for the link
- Invalidate or rotate tokens after approval or expiry.

## UI Changes

- Worker UI:
  - Show whether the estimate has been sent, viewed, and signed off.
  - Show the sign-off timestamp and any customer note.
  - Keep the current edit/review controls available until send.
- Customer UI:
  - Present a minimal, readable estimate summary.
  - Show estimate total, key line items, and customer/job identifiers.
  - Provide a single clear approve action.

## Security And Privacy Requirements

- Sign-off links must be tokenized and time-limited.
- Tokens should not expose raw job identifiers or customer data in the URL.
- Approval endpoints should be rate-limited and replay-safe.
- Approval events should be auditable.
- The approval page should only expose the minimum estimate data needed for sign-off.

## Test Coverage

Add tests for:

- token creation, expiry, and replay prevention
- valid approval submission
- expired or invalid token rejection
- worker UI visibility of sign-off state
- status transitions from sent to customer_signed_off

## Implementation Order

1. Define the approval state model and job fields.
2. Add backend token generation and approval endpoints.
3. Build the customer approval page.
4. Surface sign-off state in the worker app.
5. Add tests and release notes.

## Open Questions

- Should sign-off happen through SMS/email only, or should the app also support a QR/code flow?
- Should customer approval be treated as a legal signature or a simple acceptance record?
- Should deposits be blocked until sign-off is complete, or only recommended after sign-off?
