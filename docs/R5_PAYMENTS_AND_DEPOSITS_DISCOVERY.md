# R5 Payments And Deposits Discovery

Updated: 2026-06-24
Scope: Initial discovery slice for converting approved estimates into paid work after customer sign-off.

## Objective

Define the first safe implementation slice for payments and deposits without storing sensitive payment data in Tradeflow.

## Current Starting Point

Tradeflow already has:

- Worker-side approve/send with delivery metadata.
- Customer estimate sign-off with tokenized approval links and a public approval page.
- Mobile job detail history, dispatch grouping, and backend auth/org scoping.

That makes deposits the next natural post-approval step.

## First Slice Recommendation

Start with a narrow deposit request flow:

1. Add deposit metadata fields to the job model.
2. Create a backend endpoint that opens a hosted checkout session.
3. Persist payment status metadata only.
4. Surface deposit state in the worker UI.
5. Add tests for approved, pending, failed, and canceled states.

## Suggested Job Fields

- `depositRequested`
- `depositAmount`
- `depositCurrency`
- `depositStatus`
- `depositProvider`
- `depositSessionId`
- `depositRequestedAt`
- `depositUpdatedAt`

## Product Rules

- Deposits should only be available after estimate approval unless an org explicitly chooses otherwise.
- Tradeflow should store payment status and references, not raw card data.
- The hosted checkout page should remain the payment boundary.
- Any deposit flow should preserve the current approve/send behavior.

## Open Questions

- Which provider should be used first: Stripe, Square, or another hosted checkout option?
- Should deposit amount be fixed, percentage-based, or editable per job?
- Should a deposit require customer sign-off first, or merely a sent estimate?
- Should failed deposit attempts retry automatically or require worker action?

## Delivery Order

1. Finalize provider choice and secret/env requirements.
2. Add backend payment session creation.
3. Add worker UI state for deposit tracking.
4. Add regression tests and security review.
5. Update release notes and operational docs.
