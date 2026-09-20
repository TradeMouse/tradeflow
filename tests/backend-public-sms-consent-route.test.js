import assert from "node:assert/strict";
import test from "node:test";

import { createPublicSmsConsentSupport } from "../apps/backend/src/routes/public-sms-consent.js";

test("isSmsConsentExpired fails closed when expiresAt is missing or unparseable", () => {
  const support = createPublicSmsConsentSupport({
    smsConsentTokenTtlMs: 604_800_000,
    smsConsentPageBaseUrl: ""
  });

  // Regression check: this used to return false (never expires) whenever
  // Date.parse failed, which is exactly the shape of a registry-sourced approval
  // record that never received an explicit expiresAt (see
  // file-backed-sms-consent-registry.js's normalizeApprovalRecord).
  assert.equal(support.isSmsConsentExpired({ expiresAt: "" }), true);
  assert.equal(support.isSmsConsentExpired({ expiresAt: "not-a-date" }), true);
  assert.equal(support.isSmsConsentExpired({}), true);
  assert.equal(
    support.isSmsConsentExpired({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    false
  );
  assert.equal(
    support.isSmsConsentExpired({ expiresAt: new Date(Date.now() - 60_000).toISOString() }),
    true
  );
});

test("createSmsConsentIssue produces a well-formed consent link with a real future expiry", () => {
  const support = createPublicSmsConsentSupport({
    smsConsentTokenTtlMs: 604_800_000,
    smsConsentPageBaseUrl: ""
  });

  const issue = support.createSmsConsentIssue({
    requestOrigin: "https://app.tradeflow.test",
    channel: "sms"
  });

  assert.equal(support.isSmsConsentExpired(issue), false);
  assert.ok(issue.consentUrl.startsWith("https://app.tradeflow.test/sms-consent?"));
});
