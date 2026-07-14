import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeSessionAuth,
  resolveSessionToken,
  sessionAuthEquals
} from "../apps/mobile/src/utils/session-auth.js";

test("normalizeSessionAuth rejects invalid or tokenless values", () => {
  assert.equal(normalizeSessionAuth(null), null);
  assert.equal(normalizeSessionAuth([]), null);
  assert.equal(normalizeSessionAuth({ refreshToken: "refresh-only" }), null);
  assert.equal(resolveSessionToken(null), "");
});

test("normalizeSessionAuth trims and preserves supported session fields", () => {
  assert.deepEqual(
    normalizeSessionAuth({
      accessToken: " access-token ",
      refreshToken: " refresh-token ",
      expiresAt: " 2026-07-03T12:00:00.000Z ",
      issuedAt: " 2026-07-03T11:00:00.000Z ",
      subject: " user-1 ",
      tokenType: " Bearer ",
      ignored: "value"
    }),
    {
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: "2026-07-03T12:00:00.000Z",
      issuedAt: "2026-07-03T11:00:00.000Z",
      subject: "user-1",
      tokenType: "Bearer"
    }
  );
});

test("resolveSessionToken and sessionAuthEquals compare normalized sessions", () => {
  const left = {
    accessToken: " token ",
    refreshToken: "refresh",
    expiresAt: "2026-07-03T12:00:00.000Z"
  };
  const right = {
    accessToken: "token",
    refreshToken: " refresh ",
    expiresAt: " 2026-07-03T12:00:00.000Z "
  };

  assert.equal(resolveSessionToken(left), "token");
  assert.equal(sessionAuthEquals(null, undefined), true);
  assert.equal(sessionAuthEquals(left, right), true);
  assert.equal(sessionAuthEquals(left, { ...right, refreshToken: "different" }), false);
  assert.equal(sessionAuthEquals(left, null), false);
});

test("session auth equality handles token type and subject mismatches", () => {
  const base = {
    accessToken: " token ",
    refreshToken: " refresh ",
    expiresAt: " 2026-07-03T12:00:00.000Z ",
    issuedAt: " 2026-07-03T11:00:00.000Z ",
    subject: " user-1 ",
    tokenType: " bearer "
  };

  assert.equal(
    sessionAuthEquals(base, {
      accessToken: "token",
      refreshToken: "refresh",
      expiresAt: "2026-07-03T12:00:00.000Z",
      issuedAt: "2026-07-03T11:00:00.000Z",
      subject: "user-1",
      tokenType: "bearer"
    }),
    true
  );
  assert.equal(
    sessionAuthEquals(base, {
      accessToken: "token",
      refreshToken: "refresh",
      expiresAt: "2026-07-03T12:00:00.000Z",
      issuedAt: "2026-07-03T11:00:00.000Z",
      subject: "user-2",
      tokenType: "bearer"
    }),
    false
  );
  assert.equal(
    sessionAuthEquals(base, {
      accessToken: "token",
      refreshToken: "refresh",
      expiresAt: "2026-07-03T12:00:00.000Z",
      issuedAt: "2026-07-03T11:00:00.000Z",
      subject: "user-1",
      tokenType: "pop"
    }),
    false
  );
});

test("session auth normalization handles empty payloads and blank access tokens", () => {
  assert.equal(normalizeSessionAuth(null), null);
  assert.equal(normalizeSessionAuth([]), null);
  assert.equal(normalizeSessionAuth({ accessToken: "   " }), null);
  assert.equal(resolveSessionToken(null), "");
  assert.equal(sessionAuthEquals(null, null), true);
  assert.equal(
    sessionAuthEquals(
      { accessToken: " token " },
      { accessToken: "token", tokenType: "bearer" }
    ),
    false
  );
});
