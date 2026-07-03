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
