import assert from "node:assert/strict";
import test from "node:test";

import { createPublicCustomerSignOffSupport } from "../apps/backend/src/routes/public-customer-signoff.js";

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    return value.trim().slice(0, maxLength);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return null;
}

function toFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function createSupport(overrides = {}) {
  return createPublicCustomerSignOffSupport({
    getStore: overrides.getStore,
    readOptionalJsonBody: overrides.readOptionalJsonBody || (async () => ({})),
    writeJson: overrides.writeJson,
    sanitizeString,
    roundMoney,
    toFiniteNumber,
    customerSignOffTokenTtlMs: overrides.customerSignOffTokenTtlMs || 604_800_000,
    customerSignOffPageBaseUrl: overrides.customerSignOffPageBaseUrl
  });
}

test("isCustomerSignOffExpired fails closed when expiresAt is missing or unparseable", () => {
  const support = createSupport();

  assert.equal(support.isCustomerSignOffExpired({ expiresAt: "" }), true);
  assert.equal(support.isCustomerSignOffExpired({ expiresAt: "not-a-date" }), true);
  assert.equal(support.isCustomerSignOffExpired({}), true);
  assert.equal(
    support.isCustomerSignOffExpired({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    false
  );
  assert.equal(
    support.isCustomerSignOffExpired({ expiresAt: new Date(Date.now() - 60_000).toISOString() }),
    true
  );
});

test("createCustomerSignOffIssue falls back to an origin-derived url when the configured base is malformed", () => {
  const support = createSupport({
    customerSignOffPageBaseUrl: "not a valid url"
  });

  const issue = support.createCustomerSignOffIssue({
    requestOrigin: "https://app.tradeflow.test",
    channel: "sms"
  });

  assert.ok(issue.signOffUrl.startsWith("https://app.tradeflow.test/signoff?"));
  assert.match(issue.signOffUrl, /token=/);
});

test("customer sign-off lookup persists the first view instead of throwing it away", async () => {
  const upsertCalls = [];
  const job = {
    id: "job-viewed",
    status: "approved",
    customer: { name: "Alex Rivera" },
    lineItems: [],
    customerSignOff: {
      tokenHash: "abc123",
      issuedAt: "2026-07-01T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "pending",
      viewedAt: ""
    }
  };
  let captured = null;
  const support = createSupport({
    getStore: () => ({
      async findByCustomerSignOffTokenHash() {
        return { orgId: "org-demo", job, persistence: { persisted: true } };
      },
      async upsert(orgId, nextJob) {
        upsertCalls.push({ orgId, nextJob });
        return { ok: true, job: nextJob, persistence: { persisted: true } };
      }
    }),
    writeJson: (_response, status, body) => {
      captured = { status, body };
    }
  });

  await support.handlePublicCustomerSignOffLookupRequest({}, { token: "raw-token" });

  assert.equal(upsertCalls.length, 1);
  assert.equal(upsertCalls[0].nextJob.customerSignOff.status, "viewed");
  assert.ok(upsertCalls[0].nextJob.customerSignOff.viewedAt);
  assert.equal(captured.status, 200);
  assert.equal(captured.body.customerSignOff.status, "viewed");
});

test("customer sign-off lookup does not re-persist once already viewed", async () => {
  const upsertCalls = [];
  const job = {
    id: "job-already-viewed",
    status: "approved",
    customer: { name: "Alex Rivera" },
    lineItems: [],
    customerSignOff: {
      tokenHash: "abc123",
      issuedAt: "2026-07-01T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "viewed",
      viewedAt: "2026-07-01T01:00:00.000Z"
    }
  };
  const support = createSupport({
    getStore: () => ({
      async findByCustomerSignOffTokenHash() {
        return { orgId: "org-demo", job, persistence: { persisted: true } };
      },
      async upsert(orgId, nextJob) {
        upsertCalls.push({ orgId, nextJob });
        return { ok: true, job: nextJob, persistence: { persisted: true } };
      }
    }),
    writeJson: () => {}
  });

  await support.handlePublicCustomerSignOffLookupRequest({}, { token: "raw-token" });

  assert.equal(upsertCalls.length, 0);
});

test("approving a customer sign-off after the job has already moved to an operational status does not 409", async () => {
  let captured = null;
  const job = {
    id: "job-scheduled",
    status: "scheduled",
    customer: { name: "Alex Rivera" },
    lineItems: [],
    customerSignOff: {
      tokenHash: "abc123",
      issuedAt: "2026-07-01T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "pending",
      viewedAt: ""
    }
  };
  const support = createSupport({
    getStore: () => ({
      async findByCustomerSignOffTokenHash() {
        return { orgId: "org-demo", job, persistence: { persisted: true } };
      },
      async upsert(orgId, nextJob) {
        return { ok: true, job: nextJob, persistence: { persisted: true } };
      }
    }),
    writeJson: (_response, status, body) => {
      captured = { status, body };
    }
  });

  await support.handlePublicCustomerSignOffApprovalRequest({}, {}, { token: "raw-token" });

  assert.equal(captured.status, 200);
  assert.equal(captured.body.customerSignOff.status, "approved");
  // Regression check: this used to unconditionally force status to
  // "customer_signed_off", which server.js's isValidStatusTransition rejects from
  // "scheduled" — producing a confusing 409 on a legitimate customer approval.
});
