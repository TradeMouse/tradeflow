import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateEntitlement, billingGateDeniedPayload } from "../apps/backend/src/billing/entitlements.js";
import { PAST_DUE_GRACE_MS, publicPricingPayload } from "../apps/backend/src/billing/plans.js";
import {
  applyStripeBillingEvent,
  assertOnboardingAdmin,
  createBillingRouteSupport,
  createSaasCheckoutSession,
  resolveSignupClientKey,
  toPublicBillingSummary,
  verifyStripeWebhookSignature
} from "../apps/backend/src/routes/billing.js";
import { FileBackedBillingStore } from "../apps/backend/src/storage/file-backed-billing-store.js";

test("assertOnboardingAdmin fails closed without configured token", () => {
  const missing = assertOnboardingAdmin(
    { headers: { authorization: "Bearer anything" } },
    ""
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 503);

  const unauthorized = assertOnboardingAdmin(
    { headers: {} },
    "operator-secret"
  );
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.status, 401);

  const bad = assertOnboardingAdmin(
    { headers: { authorization: "Bearer wrong" } },
    "operator-secret"
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 401);

  const ok = assertOnboardingAdmin(
    { headers: { authorization: "Bearer operator-secret" } },
    "operator-secret"
  );
  assert.equal(ok.ok, true);
});

test("evaluateEntitlement keeps free/active entitled and applies 7-day past_due grace", () => {
  const now = () => new Date("2026-10-06T12:00:00.000Z");

  assert.equal(evaluateEntitlement({ billingStatus: "free", planId: "free" }, { now }).entitled, true);
  assert.equal(evaluateEntitlement({ billingStatus: "active", planId: "starter" }, { now }).entitled, true);
  assert.equal(evaluateEntitlement({ billingStatus: "canceled", planId: "starter" }, { now }).entitled, false);

  const withinGrace = evaluateEntitlement({
    billingStatus: "past_due",
    planId: "starter",
    pastDueSince: new Date(now().getTime() - (PAST_DUE_GRACE_MS - 60_000)).toISOString()
  }, { now });
  assert.equal(withinGrace.entitled, true);
  assert.equal(withinGrace.graceActive, true);

  const pastGrace = evaluateEntitlement({
    billingStatus: "past_due",
    planId: "starter",
    pastDueSince: new Date(now().getTime() - (PAST_DUE_GRACE_MS + 60_000)).toISOString()
  }, { now });
  assert.equal(pastGrace.entitled, false);
  assert.equal(pastGrace.reason, "past_due_grace_expired");

  const denied = billingGateDeniedPayload(pastGrace, "send");
  assert.equal(denied.code, "billing_entitlement_denied");
  assert.match(denied.error, /past due/i);
});

test("FileBackedBillingStore persists org billing and access-code principals", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tf-billing-"));
  const filePath = join(tempDir, "billing.json");
  try {
    const store = new FileBackedBillingStore({
      filePath,
      now: () => new Date("2026-10-06T00:00:00.000Z")
    });

    const created = await store.getOrCreate("org-demo");
    assert.equal(created.ok, true);
    assert.equal(created.billing.billingStatus, "free");
    assert.equal(created.billing.planId, "free");

    const access = await store.issueSignupAccessCode("org-demo");
    assert.equal(access.ok, true);
    assert.match(access.accessCode, /^tf_/);

    const principal = await store.findPrincipalByAccessCode(access.accessCode);
    assert.deepEqual(principal, { orgId: "org-demo", userId: "user-owner" });

    const reloaded = new FileBackedBillingStore({ filePath });
    await reloaded.warm();
    const again = reloaded.resolveAccessCodePrincipalSync(access.accessCode);
    assert.deepEqual(again, { orgId: "org-demo", userId: "user-owner" });

    const usage = await reloaded.incrementSmsUsage("org-demo", { count: 3 });
    assert.equal(usage.billing.smsUsedPeriod, 3);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("verifyStripeWebhookSignature accepts valid HMAC and rejects bad signatures", () => {
  const secret = "whsec_test_secret";
  const rawBody = Buffer.from(JSON.stringify({ id: "evt_1", type: "invoice.paid" }), "utf8");
  const timestamp = Math.floor(Date.parse("2026-10-06T12:00:00.000Z") / 1000);
  const signed = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`, "utf8")
    .digest("hex");

  const ok = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: `t=${timestamp},v1=${signed}`,
    secret,
    now: () => new Date("2026-10-06T12:00:30.000Z")
  });
  assert.equal(ok.ok, true);

  const bad = verifyStripeWebhookSignature({
    rawBody,
    signatureHeader: `t=${timestamp},v1=deadbeef`,
    secret,
    now: () => new Date("2026-10-06T12:00:30.000Z")
  });
  assert.equal(bad.ok, false);
});

test("createSaasCheckoutSession uses subscription mode and saas_subscription metadata", async () => {
  let capturedBody = "";
  const result = await createSaasCheckoutSession({
    orgId: "org-demo",
    planId: "starter",
    interval: "month",
    priceId: "price_starter_monthly",
    customerId: "cus_123",
    smsMeteredPriceId: "price_sms_metered",
    stripeSecretKey: "sk_test_123",
    origin: "https://app.tradeflow.test",
    successUrl: "https://app.tradeflow.test/billing/success",
    cancelUrl: "https://app.tradeflow.test/billing/cancel",
    fetchImpl: async (_url, init) => {
      capturedBody = String(init.body || "");
      return {
        ok: true,
        json: async () => ({
          id: "cs_test_saas",
          url: "https://checkout.stripe.com/c/pay/cs_test_saas"
        })
      };
    }
  });

  assert.equal(result.provider, "stripe");
  assert.equal(result.purpose, "saas_subscription");
  assert.match(capturedBody, /mode=subscription/);
  assert.match(capturedBody, /metadata%5Bpurpose%5D=saas_subscription|metadata\[purpose\]=saas_subscription/);
  assert.match(capturedBody, /price_starter_monthly/);
  assert.match(capturedBody, /price_sms_metered/);
  assert.match(capturedBody, /automatic_tax/);
  assert.doesNotMatch(capturedBody, /purpose=deposit/);
});

test("createSaasCheckoutSession falls back to simulated without Stripe key", async () => {
  const result = await createSaasCheckoutSession({
    orgId: "org-demo",
    planId: "pro",
    interval: "year",
    stripeSecretKey: "",
    origin: "http://localhost:4180",
    now: () => new Date("2026-10-06T00:00:00.000Z")
  });
  assert.equal(result.provider, "simulated");
  assert.equal(result.mode, "subscription");
  assert.match(result.checkoutUrl, /simulated-billing-checkout/);
});

test("billing routes: summary, soft gate, webhook idempotency, SMS overage reporting", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tf-billing-routes-"));
  const store = new FileBackedBillingStore({
    filePath: join(tempDir, "billing.json"),
    now: () => new Date("2026-10-06T12:00:00.000Z")
  });

  let captured = null;
  const writeJson = (_response, status, body) => {
    captured = { status, body };
  };

  const routes = createBillingRouteSupport({
    authenticate: () => ({ ok: true, principal: { orgId: "org-demo", userId: "user-dev" } }),
    resolveRequestOrg: () => ({ ok: true, orgId: "org-demo" }),
    readJsonBody: async () => ({}),
    readRawBody: async () => Buffer.from(""),
    writeJson,
    billingStore: store,
    resolveRequestOrigin: () => "http://localhost:4180",
    stripeSecretKey: "",
    stripeWebhookSecret: "",
    now: () => new Date("2026-10-06T12:00:00.000Z"),
    tokenMap: new Map(),
    sessionStore: { resolveAccessToken: () => ({ ok: false }) }
  });

  await routes.handleBillingRequest(
    { method: "GET", headers: {} },
    {},
    { action: "summary" }
  );
  assert.equal(captured.status, 200);
  assert.equal(captured.body.billing.billingStatus, "free");
  assert.equal(captured.body.billing.entitled, true);

  await store.upsert("org-demo", {
    billingStatus: "canceled",
    planId: "starter",
    pastDueSince: ""
  });
  const gate = await routes.assertOrgEntitled({ headers: {} }, { feature: "send" });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 402);
  assert.equal(gate.body.code, "billing_entitlement_denied");

  await store.upsert("org-demo", {
    billingStatus: "active",
    planId: "starter",
    smsIncludedMonthly: 2,
    smsUsedPeriod: 0,
    stripeCustomerId: "cus_demo"
  });

  const meter1 = await routes.recordSuccessfulSmsSend("org-demo", { provider: "twilio", quantity: 1 });
  assert.equal(meter1.ok, true);
  assert.equal(meter1.overageReported, false);

  const meter2 = await routes.recordSuccessfulSmsSend("org-demo", { provider: "twilio", quantity: 1 });
  assert.equal(meter2.smsUsedPeriod, 2);
  assert.equal(meter2.overageReported, false);

  const meter3 = await routes.recordSuccessfulSmsSend("org-demo", { provider: "simulated", quantity: 1 });
  assert.equal(meter3.smsUsedPeriod, 3);
  assert.equal(meter3.overageReported, true);

  const event = {
    id: "evt_test_1",
    type: "customer.subscription.updated",
    data: {
      object: {
        id: "sub_123",
        object: "subscription",
        status: "past_due",
        customer: "cus_demo",
        metadata: { orgId: "org-demo", purpose: "saas_subscription", planId: "starter" },
        current_period_start: Math.floor(Date.parse("2026-10-01T00:00:00.000Z") / 1000),
        current_period_end: Math.floor(Date.parse("2026-11-01T00:00:00.000Z") / 1000),
        items: { data: [] }
      }
    }
  };

  const applied = await applyStripeBillingEvent(event, {
    billingStore: store,
    now: () => new Date("2026-10-06T12:00:00.000Z")
  });
  assert.equal(applied.handled, true);
  await store.markWebhookEventProcessed("org-demo", "evt_test_1");
  assert.equal(await store.hasProcessedWebhookEvent("evt_test_1"), true);

  const depositIgnored = await applyStripeBillingEvent({
    id: "evt_deposit",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_deposit",
        mode: "payment",
        metadata: { purpose: "deposit", orgId: "org-demo", jobId: "job-1" }
      }
    }
  }, { billingStore: store });
  assert.equal(depositIgnored.handled, false);

  await rm(tempDir, { recursive: true, force: true });
});

test("public pricing payload matches confirmed packaging", () => {
  const pricing = publicPricingPayload();
  assert.equal(pricing.plans[0].monthlyCents, 4900);
  assert.equal(pricing.plans[0].annualCents, 49000);
  assert.equal(pricing.plans[0].seatLimit, 2);
  assert.equal(pricing.plans[0].smsIncludedMonthly, 100);
  assert.equal(pricing.plans[1].monthlyCents, 9900);
  assert.equal(pricing.plans[1].annualCents, 99000);
  assert.equal(pricing.plans[1].seatLimit, 5);
  assert.equal(pricing.plans[1].smsIncludedMonthly, 400);
  assert.equal(pricing.overagePerSmsCents, 2);
});

test("toPublicBillingSummary counts signup owner when members array is empty", () => {
  const legacy = toPublicBillingSummary({
    orgId: "org-legacy",
    planId: "free",
    billingStatus: "free",
    members: [],
    accessCodeHash: "abc123",
    signupUserId: "user-owner",
    seatLimit: 2
  });
  assert.equal(legacy.seatUsed, 1);

  const hydrated = toPublicBillingSummary({
    orgId: "org-crew",
    planId: "starter",
    billingStatus: "active",
    seatLimit: 2,
    members: [
      { memberId: "mem_owner", userId: "user-owner", role: "owner", status: "active" },
      { memberId: "mem_a", userId: "user-a", role: "member", status: "invited" },
      { memberId: "mem_b", userId: "user-b", role: "member", status: "revoked" }
    ]
  });
  assert.equal(hydrated.seatUsed, 2);

  const blank = toPublicBillingSummary({
    orgId: "org-blank",
    planId: "free",
    billingStatus: "free",
    members: [],
    accessCodeHash: "",
    signupUserId: ""
  });
  assert.equal(blank.seatUsed, 0);
});

test("billing webhook route verifies signature when secret configured", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tf-billing-wh-"));
  const store = new FileBackedBillingStore({ filePath: join(tempDir, "billing.json") });
  await store.upsert("org-demo", {
    billingStatus: "incomplete",
    planId: "starter",
    stripeCustomerId: "cus_demo"
  });

  let captured = null;
  const secret = "whsec_abc";
  const event = {
    id: "evt_paid_1",
    type: "invoice.paid",
    data: {
      object: {
        customer: "cus_demo",
        subscription: "sub_1",
        metadata: { orgId: "org-demo" }
      }
    }
  };
  const rawBody = Buffer.from(JSON.stringify(event), "utf8");
  const timestamp = Math.floor(Date.parse("2026-10-06T12:00:00.000Z") / 1000);
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`, "utf8")
    .digest("hex");

  const routes = createBillingRouteSupport({
    authenticate: () => ({ ok: false, status: 401, error: "no" }),
    resolveRequestOrg: () => ({ ok: false, error: "no" }),
    readJsonBody: async () => ({}),
    readRawBody: async () => rawBody,
    writeJson: (_r, status, body) => {
      captured = { status, body };
    },
    billingStore: store,
    stripeWebhookSecret: secret,
    now: () => new Date("2026-10-06T12:00:10.000Z"),
    tokenMap: new Map(),
    sessionStore: { resolveAccessToken: () => ({ ok: false }) }
  });

  await routes.handleBillingRequest(
    {
      method: "POST",
      headers: { "stripe-signature": `t=${timestamp},v1=${signature}` }
    },
    {},
    { action: "webhook" }
  );

  assert.equal(captured.status, 200);
  assert.equal(captured.body.received, true);
  const billing = await store.getByOrgId("org-demo");
  assert.equal(billing.billing.billingStatus, "active");

  await rm(tempDir, { recursive: true, force: true });
});

test("signup email validation rejects disposable domains and normalizes email", async () => {
  const { validateSignupEmail, normalizeBillingEmail, maskEmail } = await import(
    "../apps/backend/src/storage/file-backed-billing-store.js"
  );
  assert.equal(normalizeBillingEmail(" Owner@Shop.COM "), "owner@shop.com");
  assert.equal(validateSignupEmail("owner@shop.com").ok, true);
  assert.equal(validateSignupEmail("bad").ok, false);
  assert.equal(validateSignupEmail("a@mailinator.com").code, "email_disposable");
  assert.match(maskEmail("owner@shop.com"), /@shop\.com$/);
});

test("resolveSignupClientKey prefers x-forwarded-for over socket address", () => {
  assert.equal(
    resolveSignupClientKey({
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
      socket: { remoteAddress: "127.0.0.1" }
    }),
    "203.0.113.9"
  );
  assert.equal(
    resolveSignupClientKey({
      headers: {},
      socket: { remoteAddress: "127.0.0.1" }
    }),
    "127.0.0.1"
  );
});

test("pending signup create/confirm issues one free org per email", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tradeflow-signup-"));
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json")
  });

  try {
    const started = await store.createPendingSignup({
      orgDisplayName: "Unit Shop",
      email: "boss@unit.shop",
      clientKey: "test-client"
    });
    assert.equal(started.ok, true);
    assert.ok(started.verificationCode);

    const begun = await store.beginConfirmPendingSignup({
      pendingSignupId: started.pendingSignupId,
      code: started.verificationCode
    });
    assert.equal(begun.ok, true);
    assert.equal(begun.email, "boss@unit.shop");

    const parallel = await store.beginConfirmPendingSignup({
      pendingSignupId: started.pendingSignupId,
      code: started.verificationCode
    });
    assert.equal(parallel.ok, false);
    assert.equal(parallel.code, "confirm_in_flight");

    const created = await store.upsert("org_unit_test", {
      billingStatus: "free",
      planId: "free",
      orgDisplayName: begun.orgDisplayName,
      billingEmail: begun.email
    });
    assert.equal(created.ok, true);

    await store.finishPendingSignup(begun.pendingSignupId);

    const blocked = await store.createPendingSignup({
      orgDisplayName: "Second",
      email: "boss@unit.shop",
      clientKey: "test-client"
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "email_org_exists");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("abortPendingSignupConfirm restores challenge after failed org create", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tradeflow-signup-abort-"));
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json")
  });

  try {
    const started = await store.createPendingSignup({
      orgDisplayName: "Abort Shop",
      email: "abort@unit.shop",
      clientKey: "abort-client"
    });
    const begun = await store.beginConfirmPendingSignup({
      pendingSignupId: started.pendingSignupId,
      code: started.verificationCode
    });
    assert.equal(begun.ok, true);

    const aborted = await store.abortPendingSignupConfirm(begun.pendingSignupId);
    assert.equal(aborted.restored, true);

    const retry = await store.beginConfirmPendingSignup({
      pendingSignupId: started.pendingSignupId,
      code: started.verificationCode
    });
    assert.equal(retry.ok, true);
    await store.finishPendingSignup(retry.pendingSignupId);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
