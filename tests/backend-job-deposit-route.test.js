import assert from "node:assert/strict";
import test from "node:test";

import {
  createDepositCheckoutSession,
  createJobDepositRouteSupport
} from "../apps/backend/src/routes/job-deposit.js";

function buildApprovedJob(overrides = {}) {
  return {
    id: "job-deposit-1",
    status: "approved",
    customer: {
      name: "Alex Rivera",
      phone: "+15550001111",
      email: "customer@example.com",
      address: "10 Oak Street"
    },
    tradeType: "plumbing",
    summary: "Faucet repair",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 200, total: 200 }],
    depositRequested: false,
    depositAmount: 0,
    depositCurrency: "USD",
    depositStatus: "none",
    depositProvider: "",
    depositSessionId: "",
    depositCheckoutUrl: "",
    depositRequestedAt: "",
    depositUpdatedAt: "",
    ...overrides
  };
}

function createRouteHarness(options = {}) {
  let capturedResponse = null;
  let upsertedJob = null;

  const auth = options.auth || {
    ok: true,
    principal: { orgId: "org-demo", userId: "user-dev" }
  };
  const orgResolution = options.orgResolution || {
    ok: true,
    orgId: "org-demo"
  };
  const job = options.job || buildApprovedJob();
  const body = Object.prototype.hasOwnProperty.call(options, "body")
    ? options.body
    : { amount: 60, currency: "USD" };

  const route = createJobDepositRouteSupport({
    authenticate: () => auth,
    resolveRequestOrg: () => orgResolution,
    readJsonBody: options.readJsonBody || (async () => body),
    writeJson: (_response, status, responseBody) => {
      capturedResponse = { status, body: responseBody };
    },
    getStore: () => ({
      async findByOrgAndId() {
        return {
          job: Object.prototype.hasOwnProperty.call(options, "lookupJob") ? options.lookupJob : job,
          persistence: { persisted: true, degraded: false }
        };
      },
      async upsert(_orgId, nextJob) {
        upsertedJob = nextJob;
        if (typeof options.upsert === "function") {
          return options.upsert(_orgId, nextJob);
        }
        return {
          ok: true,
          job: nextJob,
          persistence: { persisted: true, degraded: false }
        };
      }
    }),
    sanitizeString: (value, maxLength) => {
      if (typeof value === "string") {
        return value.trim().slice(0, maxLength);
      }
      if (typeof value === "number" && Number.isFinite(value)) {
        return String(value).slice(0, maxLength);
      }
      return null;
    },
    sanitizeMoney: (value) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
    },
    roundMoney: (value) => Math.round(Number(value) * 100) / 100,
    resolveRequestOrigin: () => "https://backend.tradeflow.test",
    createCheckoutSession: options.createCheckoutSession,
    now: options.now || (() => new Date("2026-06-24T15:00:00.000Z")),
    tokenMap: new Map(),
    sessionStore: null
  });

  return {
    route,
    getResponse: () => capturedResponse,
    getUpsertedJob: () => upsertedJob
  };
}

test("deposit route rejects unauthenticated requests", async () => {
  const harness = createRouteHarness({
    auth: { ok: false, status: 401, error: "Unauthorized" }
  });

  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 401);
  assert.equal(response.body.error, "Unauthorized");
});

test("deposit route rejects draft jobs", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({ status: "draft" })
  });

  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 409);
  assert.match(response.body.error, /must be approved/i);
});

test("deposit route creates simulated pending checkout when Stripe key is absent", async () => {
  const harness = createRouteHarness({
    body: { amount: 75, currency: "USD" },
    createCheckoutSession: undefined
  });

  // Force simulated path by omitting createCheckoutSession override in support —
  // harness still injects undefined, so route uses built-in simulated fallback.
  const route = createJobDepositRouteSupport({
    authenticate: () => ({ ok: true, principal: { orgId: "org-demo", userId: "user-dev" } }),
    resolveRequestOrg: () => ({ ok: true, orgId: "org-demo" }),
    readJsonBody: async () => ({ amount: 75, currency: "USD" }),
    writeJson: (_response, status, responseBody) => {
      harness._response = { status, body: responseBody };
    },
    getStore: () => ({
      async findByOrgAndId() {
        return {
          job: buildApprovedJob(),
          persistence: { persisted: true, degraded: false }
        };
      },
      async upsert(_orgId, nextJob) {
        harness._upserted = nextJob;
        return {
          ok: true,
          job: nextJob,
          persistence: { persisted: true, degraded: false }
        };
      }
    }),
    sanitizeString: (value, maxLength) => String(value || "").trim().slice(0, maxLength),
    sanitizeMoney: (value) => Math.round(Number(value) * 100) / 100,
    roundMoney: (value) => Math.round(Number(value) * 100) / 100,
    resolveRequestOrigin: () => "https://backend.tradeflow.test",
    now: () => new Date("2026-06-24T15:00:00.000Z")
  });

  await route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness._response;
  assert.equal(response.status, 200);
  assert.equal(response.body.deposit.status, "pending");
  assert.equal(response.body.deposit.provider, "simulated");
  assert.equal(response.body.deposit.amount, 75);
  assert.match(response.body.deposit.checkoutUrl, /simulated-deposit-checkout/);
  assert.equal(harness._upserted.depositStatus, "pending");
  assert.equal(harness._upserted.depositRequested, true);
  assert.equal(harness._upserted.depositAmount, 75);
});

test("deposit status helper moves pending to paid", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({
      depositRequested: true,
      depositAmount: 60,
      depositCurrency: "USD",
      depositStatus: "pending",
      depositProvider: "simulated",
      depositSessionId: "sim_dep_job-deposit-1_1",
      depositCheckoutUrl: "https://backend.tradeflow.test/simulated-deposit-checkout?session=1",
      depositRequestedAt: "2026-06-24T15:00:00.000Z",
      depositUpdatedAt: "2026-06-24T15:00:00.000Z"
    }),
    body: { status: "paid" }
  });

  await harness.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 200);
  assert.equal(response.body.deposit.status, "paid");
  assert.equal(harness.getUpsertedJob().depositStatus, "paid");
  assert.equal(harness.getUpsertedJob().depositUpdatedAt, "2026-06-24T15:00:00.000Z");
});

test("deposit status helper rejects non-pending transitions", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({
      depositStatus: "none"
    }),
    body: { status: "paid" }
  });

  await harness.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 409);
  assert.match(response.body.error, /pending/i);
});

test("createDepositCheckoutSession uses Stripe fetch when secret key is present", async () => {
  const calls = [];
  const result = await createDepositCheckoutSession({
    job: buildApprovedJob(),
    orgId: "org-demo",
    amount: 50,
    currency: "USD",
    origin: "https://backend.tradeflow.test",
    stripeSecretKey: "sk_test_123",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        async json() {
          return {
            id: "cs_test_123",
            url: "https://checkout.stripe.com/c/pay/cs_test_123"
          };
        }
      };
    }
  });

  assert.equal(result.provider, "stripe");
  assert.equal(result.sessionId, "cs_test_123");
  assert.equal(result.checkoutUrl, "https://checkout.stripe.com/c/pay/cs_test_123");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /checkout\/sessions$/);
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk_test_123");
});
