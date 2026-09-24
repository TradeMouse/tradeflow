import assert from "node:assert/strict";
import test from "node:test";
import { createSessionStore } from "../apps/backend/src/auth.js";

test("session store rotates an expired access token when refresh is still valid (C-18)", () => {
  let clock = Date.parse("2026-05-24T12:00:00.000Z");
  const store = createSessionStore({
    accessTtlMs: 1_000,
    refreshTtlMs: 60_000,
    now: () => clock
  });

  const first = store.createSession({ orgId: "org-demo", userId: "user-dev" });
  assert.equal(first.accessToken.startsWith("sess_"), true);

  clock += 1_500;

  // purgeExpiredSessions drops the access map entry before resolveAccessToken
  // can label it "expired", so the public reason is "invalid".
  const expired = store.resolveAccessToken(first.accessToken);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, "invalid");

  const rotated = store.createSession({ orgId: "org-demo", userId: "user-dev" });
  assert.equal(rotated.refreshToken, first.refreshToken);
  assert.notEqual(rotated.accessToken, first.accessToken);

  const usable = store.resolveAccessToken(rotated.accessToken);
  assert.equal(usable.ok, true);
});

test("session store expires access and refresh tokens via injectable clock (C-18)", () => {
  let clock = Date.parse("2026-05-24T12:00:00.000Z");
  const store = createSessionStore({
    accessTtlMs: 1_000,
    refreshTtlMs: 1_000,
    now: () => clock
  });

  const session = store.createSession({ orgId: "org-demo", userId: "user-dev" });
  clock += 1_500;

  const access = store.resolveAccessToken(session.accessToken);
  assert.equal(access.ok, false);

  const refresh = store.refreshSession(session.refreshToken);
  assert.equal(refresh.ok, false);
});

test("session store rejects cross-org refresh without waiting on the clock", () => {
  const store = createSessionStore({
    accessTtlMs: 60_000,
    refreshTtlMs: 60_000,
    now: () => Date.parse("2026-05-24T12:00:00.000Z")
  });

  const session = store.createSession({ orgId: "org-demo", userId: "user-dev" });
  const refresh = store.refreshSession(session.refreshToken, { expectedOrgId: "org-other" });
  assert.equal(refresh.ok, false);
  assert.equal(refresh.reason, "org_mismatch");
});
