import assert from "node:assert/strict";
import test from "node:test";

import {
  createDepositCheckoutSession,
  createJobDepositRouteSupport,
  normalizeDepositMetadata,
  verifyStripeCheckoutSessionStatus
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
    resolveRequestOrigin: options.resolveRequestOrigin === undefined
      ? () => "https://backend.tradeflow.test"
      : options.resolveRequestOrigin,
    createCheckoutSession: options.createCheckoutSession,
    verifyCheckoutSessionStatus: options.verifyCheckoutSessionStatus,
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

test("deposit route parsers match deposit and status paths", () => {
  const harness = createRouteHarness();
  assert.deepEqual(harness.route.parseJobDepositRoute("/api/jobs/job%2F1/deposit"), {
    jobId: "job/1"
  });
  assert.equal(harness.route.parseJobDepositRoute("/api/jobs/job-1/send"), null);
  assert.deepEqual(harness.route.parseJobDepositStatusRoute("/api/jobs/job%2F1/deposit/status"), {
    jobId: "job/1"
  });
  assert.equal(harness.route.parseJobDepositStatusRoute("/api/jobs/job-1/deposit"), null);
});

test("deposit route rejects unauthenticated requests", async () => {
  const harness = createRouteHarness({
    auth: { ok: false, status: 401, error: "Unauthorized" }
  });

  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 401);
  assert.equal(response.body.error, "Unauthorized");
});

test("deposit route rejects cross-org requests", async () => {
  const harness = createRouteHarness({
    orgResolution: { ok: false, error: "Forbidden org" }
  });

  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 403);
  assert.equal(harness.getResponse().body.error, "Forbidden org");
});

test("deposit route rejects non-POST methods", async () => {
  const harness = createRouteHarness();
  await harness.route.handleJobDepositRequest({ method: "GET" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 405);
});

test("deposit route rejects invalid JSON bodies", async () => {
  const harness = createRouteHarness({
    readJsonBody: async () => {
      throw new Error("Invalid JSON body");
    }
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 400);
  assert.equal(harness.getResponse().body.error, "Invalid JSON body");
});

test("deposit route returns 404 when job is missing", async () => {
  const harness = createRouteHarness({ lookupJob: null });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "missing" });
  assert.equal(harness.getResponse().status, 404);
  assert.match(harness.getResponse().body.error, /not found/i);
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

test("deposit route rejects non-positive amounts", async () => {
  const harness = createRouteHarness({
    body: { amount: 0, currency: "USD" }
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 422);
  assert.match(harness.getResponse().body.error, /positive/i);
});

test("deposit route rejects non-USD currencies", async () => {
  const harness = createRouteHarness({
    body: { amount: 40, currency: "eur" }
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 422);
  assert.match(harness.getResponse().body.error, /USD/i);
});

test("deposit route creates simulated pending checkout when Stripe key is absent", async () => {
  const harness = { _response: null, _upserted: null };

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

test("deposit route uses job deposit amount and line-item fallback", async () => {
  const fromJobAmount = createRouteHarness({
    body: {},
    job: buildApprovedJob({ depositAmount: 55 })
  });
  await fromJobAmount.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(fromJobAmount.getResponse().status, 200);
  assert.equal(fromJobAmount.getResponse().body.deposit.amount, 55);

  const fromLineItems = createRouteHarness({
    body: {},
    job: buildApprovedJob({
      depositAmount: 0,
      lineItems: [{ total: 100 }, { total: 50 }]
    })
  });
  await fromLineItems.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(fromLineItems.getResponse().status, 200);
  assert.equal(fromLineItems.getResponse().body.deposit.amount, 45);

  const noAmount = createRouteHarness({
    body: {},
    job: buildApprovedJob({ depositAmount: 0, lineItems: [] })
  });
  await noAmount.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(noAmount.getResponse().status, 422);
});

test("deposit route returns 502 when checkout provider throws", async () => {
  const harness = createRouteHarness({
    createCheckoutSession: async () => {
      throw new Error("stripe down");
    }
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 502);
  assert.match(harness.getResponse().body.error, /stripe down/i);
});

test("deposit route returns 503 when deposit metadata cannot be persisted", async () => {
  const harness = createRouteHarness({
    upsert: async () => ({ ok: false, job: null, persistence: { persisted: false, degraded: true } })
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 503);
  assert.match(harness.getResponse().body.error, /persist/i);
});

test("deposit route surfaces the store's real status/error instead of flattening every upsert rejection to 503", async () => {
  // Regression check: the store returns a real status (422 invalid payload, 409
  // status-transition conflict) for validation rejections too, not just genuine
  // persistence failures. The route used to always report those as a misleading
  // "503 Failed to persist deposit metadata".
  const harness = createRouteHarness({
    upsert: async () => ({
      ok: false,
      status: 409,
      error: "Invalid status transition: approved -> draft",
      persistence: { persisted: true, degraded: false }
    })
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 409);
  assert.match(harness.getResponse().body.error, /invalid status transition/i);
});

test("deposit route accepts customer_signed_off jobs and custom checkout sessions", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({ status: "customer_signed_off" }),
    createCheckoutSession: async () => ({
      provider: "stripe",
      sessionId: "cs_test_custom",
      checkoutUrl: "https://checkout.stripe.test/cs_test_custom"
    }),
    resolveRequestOrigin: null
  });
  await harness.route.handleJobDepositRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(harness.getResponse().status, 200);
  assert.equal(harness.getResponse().body.deposit.provider, "stripe");
  assert.equal(harness.getResponse().body.deposit.sessionId, "cs_test_custom");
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

test("deposit status helper refuses to mark a real Stripe deposit paid when Stripe reports it unpaid", async () => {
  const verifyCalls = [];
  const harness = createRouteHarness({
    job: buildApprovedJob({
      depositRequested: true,
      depositAmount: 60,
      depositCurrency: "USD",
      depositStatus: "pending",
      depositProvider: "stripe",
      depositSessionId: "cs_test_unpaid_session",
      depositCheckoutUrl: "https://checkout.stripe.com/pay/cs_test_unpaid_session"
    }),
    body: { status: "paid" },
    verifyCheckoutSessionStatus: async ({ sessionId }) => {
      verifyCalls.push(sessionId);
      return { paid: false, status: "open", paymentStatus: "unpaid" };
    }
  });

  await harness.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();

  assert.deepEqual(verifyCalls, ["cs_test_unpaid_session"]);
  assert.equal(response.status, 409);
  assert.match(response.body.error, /has not been paid/i);
  // The deposit must stay pending -- no upsert should have happened.
  assert.equal(harness.getUpsertedJob(), null);
});

test("deposit status helper marks a real Stripe deposit paid once Stripe confirms it", async () => {
  const verifyCalls = [];
  const harness = createRouteHarness({
    job: buildApprovedJob({
      depositRequested: true,
      depositAmount: 60,
      depositCurrency: "USD",
      depositStatus: "pending",
      depositProvider: "stripe",
      depositSessionId: "cs_test_paid_session",
      depositCheckoutUrl: "https://checkout.stripe.com/pay/cs_test_paid_session"
    }),
    body: { status: "paid" },
    verifyCheckoutSessionStatus: async ({ sessionId }) => {
      verifyCalls.push(sessionId);
      return { paid: true, status: "complete", paymentStatus: "paid" };
    }
  });

  await harness.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();

  assert.deepEqual(verifyCalls, ["cs_test_paid_session"]);
  assert.equal(response.status, 200);
  assert.equal(response.body.deposit.status, "paid");
  assert.equal(harness.getUpsertedJob().depositStatus, "paid");
});

test("deposit status helper surfaces a 502 when Stripe verification itself fails", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({
      depositStatus: "pending",
      depositProvider: "stripe",
      depositSessionId: "cs_test_error_session"
    }),
    body: { status: "paid" },
    verifyCheckoutSessionStatus: async () => {
      throw new Error("Stripe checkout session lookup failed (500)");
    }
  });

  await harness.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 502);
  assert.match(response.body.error, /Stripe checkout session lookup failed/);
  assert.equal(harness.getUpsertedJob(), null);
});

test("deposit status helper does not call Stripe verification for failed/canceled or simulated deposits", async () => {
  const verifyCalls = [];
  const verifyCheckoutSessionStatus = async ({ sessionId }) => {
    verifyCalls.push(sessionId);
    return { paid: true, status: "complete", paymentStatus: "paid" };
  };

  const failedOnStripe = createRouteHarness({
    job: buildApprovedJob({
      depositStatus: "pending",
      depositProvider: "stripe",
      depositSessionId: "cs_test_failed_session"
    }),
    body: { status: "failed" },
    verifyCheckoutSessionStatus
  });
  await failedOnStripe.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(failedOnStripe.getResponse().status, 200);

  const paidOnSimulated = createRouteHarness({
    job: buildApprovedJob({
      depositStatus: "pending",
      depositProvider: "simulated",
      depositSessionId: "sim_dep_job-deposit-1_1"
    }),
    body: { status: "paid" },
    verifyCheckoutSessionStatus
  });
  await paidOnSimulated.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(paidOnSimulated.getResponse().status, 200);

  assert.deepEqual(verifyCalls, []);
});

test("deposit status helper surfaces persistence failures instead of always responding 200", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({
      depositStatus: "pending",
      depositProvider: "simulated",
      depositSessionId: "sim_dep_job-deposit-1_1"
    }),
    body: { status: "failed" },
    upsert: async () => ({
      ok: false,
      status: 409,
      error: "Invalid status transition",
      persistence: { persisted: true, degraded: false }
    })
  });

  await harness.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  const response = harness.getResponse();
  assert.equal(response.status, 409);
  assert.equal(response.body.error, "Invalid status transition");
});

test("deposit status helper rejects auth, method, body, and status validation errors", async () => {
  const unauthorized = createRouteHarness({
    auth: { ok: false, status: 401, error: "Unauthorized" },
    body: { status: "paid" }
  });
  await unauthorized.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(unauthorized.getResponse().status, 401);

  const forbidden = createRouteHarness({
    orgResolution: { ok: false, error: "Forbidden org" },
    body: { status: "paid" }
  });
  await forbidden.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(forbidden.getResponse().status, 403);

  const method = createRouteHarness({ body: { status: "paid" } });
  await method.route.handleJobDepositStatusRequest({ method: "GET" }, {}, { jobId: "job-deposit-1" });
  assert.equal(method.getResponse().status, 405);

  const badJson = createRouteHarness({
    readJsonBody: async () => {
      throw new Error("bad json");
    }
  });
  await badJson.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(badJson.getResponse().status, 400);

  const invalidStatus = createRouteHarness({ body: { status: "pending" } });
  await invalidStatus.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(invalidStatus.getResponse().status, 422);

  const missing = createRouteHarness({ lookupJob: null, body: { status: "paid" } });
  await missing.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
  assert.equal(missing.getResponse().status, 404);
});

test("deposit status helper rejects non-pending transitions and supports failed/canceled", async () => {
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

  for (const status of ["failed", "canceled"]) {
    const pending = createRouteHarness({
      job: buildApprovedJob({ depositStatus: "pending", depositAmount: 20 }),
      body: { status },
      now: () => new Date("not-a-real-date")
    });
    await pending.route.handleJobDepositStatusRequest({ method: "POST" }, {}, { jobId: "job-deposit-1" });
    assert.equal(pending.getResponse().status, 200);
    assert.equal(pending.getResponse().body.deposit.status, status);
    assert.match(pending.getUpsertedJob().depositUpdatedAt, /^\d{4}-/);
  }
});

test("normalizeDepositMetadata sanitizes incomplete deposit fields", () => {
  assert.deepEqual(
    normalizeDepositMetadata(null).depositStatus,
    "none"
  );
  const normalized = normalizeDepositMetadata({
    depositStatus: "mystery",
    depositAmount: "12.345",
    depositCurrency: "usd",
    depositProvider: 42,
    depositSessionId: " sess ",
    depositCheckoutUrl: " https://pay.test ",
    depositRequestedAt: "2026-01-01T00:00:00.000Z",
    depositUpdatedAt: "2026-01-02T00:00:00.000Z"
  });
  assert.equal(normalized.depositStatus, "none");
  assert.equal(normalized.depositAmount, 12.35);
  assert.equal(normalized.depositCurrency, "USD");
  assert.equal(normalized.depositProvider, "42");
  assert.equal(normalized.depositSessionId, "sess");
  assert.equal(normalized.depositRequested, false);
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

test("createDepositCheckoutSession sends a real Stripe Idempotency-Key header", async () => {
  const calls = [];
  const explicitKey = await createDepositCheckoutSession({
    job: buildApprovedJob(),
    orgId: "org-demo",
    amount: 50,
    currency: "USD",
    origin: "https://backend.tradeflow.test",
    idempotencyKey: "explicit-key-123",
    stripeSecretKey: "sk_test_123",
    fetchImpl: async (url, init) => {
      calls.push(init.headers["Idempotency-Key"]);
      return {
        ok: true,
        async json() {
          return { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" };
        }
      };
    }
  });
  assert.equal(explicitKey.sessionId, "cs_test_1");
  assert.equal(calls[0], "explicit-key-123");

  // Without an explicit key, two requests for the same job/amount/currency
  // derive the same key (so an accidental retry dedupes at Stripe), while a
  // different amount derives a different key.
  const deriveKeyFor = async (amount) => {
    let capturedKey = "";
    await createDepositCheckoutSession({
      job: buildApprovedJob(),
      orgId: "org-demo",
      amount,
      currency: "USD",
      origin: "https://backend.tradeflow.test",
      stripeSecretKey: "sk_test_123",
      fetchImpl: async (url, init) => {
        capturedKey = init.headers["Idempotency-Key"];
        return {
          ok: true,
          async json() {
            return { id: "cs_test_2", url: "https://checkout.stripe.com/c/pay/cs_test_2" };
          }
        };
      }
    });
    return capturedKey;
  };

  const keyA1 = await deriveKeyFor(50);
  const keyA2 = await deriveKeyFor(50);
  const keyB = await deriveKeyFor(75);
  assert.ok(keyA1);
  assert.equal(keyA1, keyA2);
  assert.notEqual(keyA1, keyB);
});

test("createDepositCheckoutSession falls back to simulated checkout and rejects Stripe errors", async () => {
  const simulated = await createDepositCheckoutSession({
    job: buildApprovedJob(),
    orgId: "org-demo",
    amount: 25,
    currency: "USD",
    origin: "https://backend.tradeflow.test/",
    stripeSecretKey: "   ",
    now: () => new Date("2026-06-24T15:00:00.000Z")
  });
  assert.equal(simulated.provider, "simulated");
  assert.match(simulated.checkoutUrl, /simulated-deposit-checkout/);

  await assert.rejects(
    () => createDepositCheckoutSession({
      job: buildApprovedJob(),
      orgId: "org-demo",
      amount: 25,
      currency: "USD",
      origin: "https://backend.tradeflow.test",
      stripeSecretKey: "sk_test_123",
      fetchImpl: null
    }),
    /Fetch is unavailable/
  );

  await assert.rejects(
    () => createDepositCheckoutSession({
      job: buildApprovedJob({ customer: { name: 99 } }),
      orgId: "org-demo",
      amount: 25,
      currency: "USD",
      origin: "https://backend.tradeflow.test",
      stripeSecretKey: "sk_test_123",
      fetchImpl: async () => ({
        ok: false,
        status: 400,
        async json() {
          return { error: { message: "card declined" } };
        }
      })
    }),
    /card declined/
  );

  await assert.rejects(
    () => createDepositCheckoutSession({
      job: buildApprovedJob(),
      orgId: "org-demo",
      amount: 25,
      currency: "USD",
      origin: "https://backend.tradeflow.test",
      stripeSecretKey: "sk_test_123",
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return { id: "", url: "" };
        }
      })
    }),
    /missing session url/
  );
});

test("verifyStripeCheckoutSessionStatus reports paid only when Stripe confirms both status and payment_status", async () => {
  const paid = await verifyStripeCheckoutSessionStatus({
    sessionId: "cs_test_1",
    stripeSecretKey: "sk_test_123",
    fetchImpl: async (url, init) => {
      assert.match(url, /checkout\/sessions\/cs_test_1$/);
      assert.equal(init.headers.Authorization, "Bearer sk_test_123");
      return {
        ok: true,
        async json() {
          return { status: "complete", payment_status: "paid" };
        }
      };
    }
  });
  assert.equal(paid.paid, true);

  const stillOpen = await verifyStripeCheckoutSessionStatus({
    sessionId: "cs_test_2",
    stripeSecretKey: "sk_test_123",
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { status: "open", payment_status: "unpaid" };
      }
    })
  });
  assert.equal(stillOpen.paid, false);

  const noSecret = await verifyStripeCheckoutSessionStatus({
    sessionId: "cs_test_3",
    stripeSecretKey: "",
    fetchImpl: async () => {
      throw new Error("fetch should not be called without a secret key");
    }
  });
  assert.equal(noSecret.paid, false);

  await assert.rejects(
    () => verifyStripeCheckoutSessionStatus({
      sessionId: "cs_test_4",
      stripeSecretKey: "sk_test_123",
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        async json() {
          return { error: { message: "No such checkout session" } };
        }
      })
    }),
    /No such checkout session/
  );
});
