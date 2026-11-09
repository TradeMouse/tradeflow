import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { authenticate, createSessionStore } from "../apps/backend/src/auth.js";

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

test("session store reloads refresh tokens after a process restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tf-sessions-"));
  const filePath = join(dir, "sessions.json");
  try {
    const clock = Date.parse("2026-11-09T12:00:00.000Z");
    const original = createSessionStore({
      accessTtlMs: 60_000,
      refreshTtlMs: 86_400_000,
      now: () => clock,
      filePath
    });
    const created = original.createSession({ orgId: "org-pilot", userId: "user-owner" });
    await original.flush();

    const restarted = createSessionStore({
      accessTtlMs: 60_000,
      refreshTtlMs: 86_400_000,
      now: () => clock + 120_000,
      filePath
    });
    const hydrated = await restarted.hydrate();
    assert.equal(hydrated.loaded, true);
    assert.equal(hydrated.count, 1);

    const staleAccess = restarted.resolveAccessToken(created.accessToken);
    assert.equal(staleAccess.ok, false);

    const refreshed = restarted.refreshSession(created.refreshToken);
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.session.orgId, "org-pilot");
    assert.equal(restarted.resolveAccessToken(refreshed.session.accessToken).ok, true);
    await restarted.flush();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("access codes are not API bearer tokens unless a caller opts into that resolver", () => {
  const store = createSessionStore({
    accessTtlMs: 60_000,
    refreshTtlMs: 60_000
  });
  const denied = authenticate(
    { headers: { authorization: "Bearer tf_legacy_owner_code" } },
    new Map(),
    store
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);
});
