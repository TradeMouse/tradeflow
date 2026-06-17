# Access Token Onboarding Plan

Updated: 2026-06-17
Scope: Onboarding model for Tradeflow workspace users using a short-lived access code that boots session auth.

## Goal

Let a contractor workspace join Tradeflow without asking them to manage raw backend URLs, bearer tokens, or org IDs. The access code should be a bootstrap credential, not the long-term app credential.

## Recommended Flow

1. Admin creates a workspace invite or access code.
2. User opens the invite link or enters the code in a simple join screen.
3. Backend validates the code, resolves the workspace/org, and returns session credentials.
4. Mobile stores the session auth securely and discards the bootstrap code.
5. The app opens into the managed-default experience automatically.
6. Admin-only controls remain available for enterprise custom endpoints and policy overrides.

## Current Implementation Status

- Mobile onboarding now accepts either a raw workspace code or a pasted invite link.
- The session sign-in path already exists on the backend and is used by the mobile client.
- After successful managed sign-in, the access code is cleared from the mobile setup state so it does not linger as a stored credential.
- Standard users still land on the managed-default path; enterprise custom controls remain admin-gated.

## User Experience Rules

- Standard users should see "Join workspace" language, not backend jargon.
- The first screen should not ask for a backend URL unless the user is in admin/custom mode.
- Access codes should feel temporary and disposable.
- If the code is invalid or expired, the app should explain the next step in plain language.
- Once joined, the app should prefer session auth and keep the user signed in until the session expires or is revoked.

## Security Rules

- Access codes must be short-lived, scoped to a single org/workspace, and revocable.
- Codes should be exchange-only. The app should never use them as long-term API credentials.
- Session tokens should be stored securely and rotated through the existing session auth flow.
- Custom backend URLs should stay admin-only and policy-gated.
- Standard users should not need to paste or rotate bearer tokens manually.

## Backend Contract

The onboarding exchange should return:

- Workspace/org identity
- Session auth token
- Optional refresh token or refresh material
- Role or entitlement flags
- Managed backend defaults
- Whether the user is allowed to use custom backend settings

## Mobile Contract

The mobile app should:

- Render a join screen for invite/code entry.
- Save session auth after a successful exchange.
- Prefer session auth over static tokens for normal operation.
- Keep the managed backend default as the normal path.
- Hide advanced backend editing unless admin mode is enabled.

## Suggested Implementation Slices

### Slice 1 - Join screen and copy

- Replace raw setup language with a guided join-workspace flow.
- Explain that the code is a one-time workspace access code.
- Keep admin/custom backend paths collapsed by default.

### Slice 2 - Bootstrap exchange

- Add backend endpoint for access-code validation and session issuance.
- Persist session auth securely on mobile.
- Retry/refresh session auth through the existing auth layer.

### Slice 3 - Recovery and revocation

- Add plain-language expired/invalid code recovery.
- Add admin revocation flow for lost devices or old invites.
- Ensure revoked sessions fall back to the join flow.

## Open Questions

- Should invite links be the primary path, with manual code entry as fallback?
- Should the access code be single-use or multi-use with a time limit?
- Do standard users ever need to see the managed backend URL, or should it remain fully hidden?
- Should a successful bootstrap automatically enroll the user into a specific role or team?
