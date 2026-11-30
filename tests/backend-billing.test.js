import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateEntitlement, billingGateDeniedPayload } from "../apps/backend/src/billing/entitlements.js";
import {
  FREE_VOICE_ESTIMATES_PER_MONTH,
  PAST_DUE_GRACE_MS,
  PRO_ANNUAL_CENTS,
  PRO_MONTHLY_CENTS,
  PRO_TRIAL_DAYS,
  publicPricingPayload
} from "../apps/backend/src/billing/plans.js";
import {
  applyStripeBillingEvent,
  assertOnboardingAdmin,
  createBillingRouteSupport,
  checkoutSessionIsPaid,
  createSaasCheckoutSession,
  resolveSignupClientKey,
  stripeCheckoutPaymentState,
  toPublicBillingSummary,
  verifyStripeWebhookSignature
} from "../apps/backend/src/routes/billing.js";
import { createProviderApiRouteSupport } from "../apps/backend/src/routes/provider-api.js";
import { ProviderRequestError } from "../apps/backend/src/provider-pipeline.js";
import { sanitizeString } from "../apps/backend/src/sanitize-string.js";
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
  const implicitFree = evaluateEntitlement(null, { now });
  assert.equal(implicitFree.entitled, true);
  assert.equal(implicitFree.billingStatus, "free");
  assert.equal(implicitFree.planId, "free");
  assert.equal(implicitFree.seatLimit, 1);
  assert.equal(implicitFree.smsIncludedMonthly, 100);
  assert.equal(implicitFree.voiceEstimatesIncludedMonthly, FREE_VOICE_ESTIMATES_PER_MONTH);
  assert.equal(implicitFree.voiceEstimatesRemaining, FREE_VOICE_ESTIMATES_PER_MONTH);
  assert.equal(implicitFree.voiceEstimatesUnlimited, false);
  assert.equal(evaluateEntitlement({}, { now }).billingStatus, "free");
  const blankStatus = evaluateEntitlement({ planId: "starter" }, { now });
  assert.equal(blankStatus.billingStatus, "free");
  assert.equal(blankStatus.planId, "free");
  assert.equal(blankStatus.voiceEstimatesUnlimited, false);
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
    planId: "pro",
    interval: "month",
    priceId: "price_pro_monthly",
    customerId: "cus_123",
    smsMeteredPriceId: "price_sms_metered",
    trialPeriodDays: PRO_TRIAL_DAYS,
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
  assert.match(capturedBody, /price_pro_monthly/);
  assert.match(capturedBody, /price_sms_metered/);
  assert.match(capturedBody, /automatic_tax/);
  assert.match(capturedBody, /trial_period_days%5D=14|trial_period_days\]=14/);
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
  assert.equal(captured.body.billing.planId, "free");
  assert.equal(captured.body.billing.planDisplayName, "Free");
  assert.equal(captured.body.billing.seatLimit, 1);
  assert.equal(captured.body.billing.smsIncludedMonthly, 100);
  assert.equal(captured.body.billing.voiceEstimatesIncludedMonthly, FREE_VOICE_ESTIMATES_PER_MONTH);
  assert.equal(captured.body.billing.voiceEstimatesRemaining, FREE_VOICE_ESTIMATES_PER_MONTH);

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

test("public pricing payload matches Pro packaging", () => {
  const pricing = publicPricingPayload();
  assert.equal(pricing.plans[0].planId, "free");
  assert.equal(pricing.plans[0].monthlyCents, 0);
  assert.equal(pricing.plans[0].voiceEstimatesIncludedMonthly, FREE_VOICE_ESTIMATES_PER_MONTH);
  assert.equal(pricing.plans[0].seatLimit, 1);
  assert.equal(pricing.plans[0].smsIncludedMonthly, 100);
  assert.equal(pricing.plans[1].planId, "pro");
  assert.equal(pricing.plans[1].monthlyCents, PRO_MONTHLY_CENTS);
  assert.equal(pricing.plans[1].annualCents, PRO_ANNUAL_CENTS);
  assert.equal(pricing.plans[1].trialDays, PRO_TRIAL_DAYS);
  assert.equal(pricing.plans[1].unlimitedVoiceEstimates, true);
  assert.equal(pricing.plans[1].seatLimit, 1);
  assert.equal(pricing.plans[1].smsIncludedMonthly, 400);
  assert.equal(pricing.comingSoon[0].planId, "crew");
  assert.equal(pricing.comingSoon[0].status, "coming_soon");
  assert.equal(pricing.overagePerSmsCents, 2);
  assert.equal(pricing.plans.some((plan) => plan.planId === "starter"), false);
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

test("resolveSignupClientKey uses the proxy-appended x-forwarded-for hop", () => {
  assert.equal(
    resolveSignupClientKey({
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
      socket: { remoteAddress: "127.0.0.1" }
    }),
    "10.0.0.1"
  );
  assert.equal(
    resolveSignupClientKey({
      headers: { "x-forwarded-for": "198.51.100.20" },
      socket: { remoteAddress: "127.0.0.1" }
    }),
    "198.51.100.20"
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

test("a workspace with no billing row is Free and the voice cap still applies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tf-implicit-free-"));
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json"),
    now: () => new Date("2026-11-20T00:00:00.000Z")
  });
  let captured = null;
  const routes = createBillingRouteSupport({
    authenticate: () => ({ ok: true, principal: { orgId: "org-test", userId: "user-owner" } }),
    resolveRequestOrg: () => ({ ok: true, orgId: "org-test" }),
    readJsonBody: async () => ({}),
    readRawBody: async () => Buffer.from(""),
    writeJson: (_response, status, body) => {
      captured = { status, body };
    },
    billingStore: store,
    now: () => new Date("2026-11-20T00:00:00.000Z"),
    tokenMap: new Map(),
    sessionStore: { resolveAccessToken: () => ({ ok: false }) }
  });

  try {
    const before = await store.getByOrgId("org-test");
    assert.equal(before.billing, null);

    const gate = await routes.assertOrgEntitled({ headers: {} }, { feature: "providers" });
    assert.equal(gate.ok, true);
    assert.equal(gate.entitlement.planId, "free");
    assert.equal(gate.entitlement.voiceEstimatesRemaining, FREE_VOICE_ESTIMATES_PER_MONTH);
    assert.equal((await store.getByOrgId("org-test")).billing, null);

    await routes.handleBillingRequest({ method: "GET", headers: {} }, {}, { action: "summary" });
    assert.equal(captured.body.billing.planDisplayName, "Free");
    assert.equal(captured.body.billing.seatLimit, 1);
    assert.equal(captured.body.billing.smsIncludedMonthly, 100);
    assert.equal(captured.body.billing.voiceEstimatesIncludedMonthly, FREE_VOICE_ESTIMATES_PER_MONTH);

    for (let index = 0; index < FREE_VOICE_ESTIMATES_PER_MONTH; index += 1) {
      const consumed = await store.consumeVoiceEstimate("org-test");
      assert.equal(consumed.ok, true);
    }
    const blocked = await store.consumeVoiceEstimate("org-test");
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "voice_estimate_limit_reached");
    const persisted = await store.getByOrgId("org-test");
    assert.equal(persisted.billing.planId, "free");
    assert.equal(persisted.billing.voiceEstimatesUsedPeriod, FREE_VOICE_ESTIMATES_PER_MONTH);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("legacy starter entitlements follow Pro and do not use the free voice cap", () => {
  const now = () => new Date("2026-11-15T00:00:00.000Z");
  const entitlement = evaluateEntitlement({
    billingStatus: "active",
    planId: "starter",
    voiceEstimatesUsedPeriod: 9,
    voiceEstimatePeriodStart: "2026-11-01T00:00:00.000Z"
  }, { now });
  assert.equal(entitlement.planId, "pro");
  assert.equal(entitlement.planDisplayName, "Pro");
  assert.equal(entitlement.voiceEstimatesUnlimited, true);
  assert.equal(entitlement.entitled, true);
});

test("free voice estimates reset each UTC month and Pro stays unlimited", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tf-voice-cap-"));
  let current = new Date("2026-11-20T12:00:00.000Z");
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json"),
    now: () => current
  });

  try {
    await store.getOrCreate("org-free");
    for (let index = 0; index < FREE_VOICE_ESTIMATES_PER_MONTH; index += 1) {
      const consumed = await store.consumeVoiceEstimate("org-free");
      assert.equal(consumed.ok, true, `estimate ${index + 1} should be allowed`);
    }
    const blocked = await store.consumeVoiceEstimate("org-free");
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 402);
    assert.equal(blocked.code, "voice_estimate_limit_reached");
    assert.equal(blocked.body.billing.voiceEstimatesRemaining, 0);

    const released = await store.releaseVoiceEstimate("org-free");
    assert.equal(released.ok, true);
    assert.equal(released.billing.voiceEstimatesUsedPeriod, FREE_VOICE_ESTIMATES_PER_MONTH - 1);
    const again = await store.consumeVoiceEstimate("org-free");
    assert.equal(again.ok, true);

    current = new Date("2026-12-01T00:00:00.000Z");
    const nextMonth = await store.consumeVoiceEstimate("org-free");
    assert.equal(nextMonth.ok, true);
    assert.equal(nextMonth.usage.used, 1);
    assert.equal(nextMonth.billing.voiceEstimatePeriodStart, "2026-12-01T00:00:00.000Z");

    await store.upsert("org-pro", {
      planId: "pro",
      billingStatus: "active"
    });
    for (let index = 0; index < FREE_VOICE_ESTIMATES_PER_MONTH + 2; index += 1) {
      const consumed = await store.consumeVoiceEstimate("org-pro");
      assert.equal(consumed.ok, true);
    }
    const proRecord = await store.getByOrgId("org-pro");
    assert.equal(proRecord.billing.planId, "pro");
    assert.equal(proRecord.billing.voiceEstimatesUsedPeriod, FREE_VOICE_ESTIMATES_PER_MONTH + 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkout maps legacy starter to Pro, rejects Crew, and trial completion stays trialing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tf-voice-checkout-"));
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json"),
    now: () => new Date("2026-11-20T00:00:00.000Z")
  });
  let payload = { planId: "starter", interval: "year" };
  let captured = null;
  const routes = createBillingRouteSupport({
    authenticate: () => ({ ok: true, principal: { orgId: "org-demo", userId: "user-owner" } }),
    resolveRequestOrg: () => ({ ok: true, orgId: "org-demo" }),
    readJsonBody: async () => payload,
    readRawBody: async () => Buffer.from(""),
    writeJson: (_response, status, body) => {
      captured = { status, body };
    },
    billingStore: store,
    stripeSecretKey: "",
    now: () => new Date("2026-11-20T00:00:00.000Z"),
    tokenMap: new Map(),
    sessionStore: { resolveAccessToken: () => ({ ok: false }) }
  });

  try {
    await routes.handleBillingRequest(
      { method: "POST", headers: {} },
      {},
      { action: "checkout" }
    );
    assert.equal(captured.status, 200);
    assert.equal(captured.body.billing.planId, "pro");
    assert.match(captured.body.checkout.checkoutUrl, /plan=pro/);
    assert.match(captured.body.checkout.checkoutUrl, /interval=year/);

    payload = { planId: "crew", interval: "month" };
    await routes.handleBillingRequest(
      { method: "POST", headers: {} },
      {},
      { action: "checkout" }
    );
    assert.equal(captured.status, 422);
    assert.match(captured.body.error, /planId pro/);

    const applied = await applyStripeBillingEvent({
      id: "evt_trial",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_trial",
          mode: "subscription",
          payment_status: "no_payment_required",
          metadata: {
            purpose: "saas_subscription",
            orgId: "org-demo",
            planId: "pro",
            trialDays: "14"
          },
          customer: "cus_demo",
          subscription: "sub_trial"
        }
      }
    }, {
      billingStore: store,
      now: () => new Date("2026-11-20T00:00:00.000Z")
    });
    assert.equal(applied.handled, true);
    const billing = await store.getByOrgId("org-demo");
    assert.equal(billing.billing.billingStatus, "trialing");
    assert.equal(billing.billing.planId, "pro");
    assert.equal(billing.billing.seatLimit, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("extract route enforces the free cap and releases it when the provider fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tf-voice-extract-"));
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json"),
    now: () => new Date("2026-11-20T00:00:00.000Z")
  });
  await store.getOrCreate("org-demo");
  let failNext = false;
  let captured = null;
  let extractions = 0;
  const routes = createProviderApiRouteSupport({
    authenticate: () => ({ ok: true, principal: { orgId: "org-demo", userId: "user-dev" } }),
    resolveRequestOrg: () => ({ ok: true, orgId: "org-demo" }),
    readJsonBody: async () => ({ transcript: "Replace the kitchen faucet." }),
    writeJson: (_response, status, body) => {
      captured = { status, body };
    },
    providerPipeline: {
      extract: async () => {
        extractions += 1;
        if (failNext) {
          throw new ProviderRequestError(502, "upstream failed");
        }
        return { extraction: { summary: "Faucet" }, meta: { source: "test" } };
      }
    },
    providerRequestLimiter: { allow: () => true },
    observability: {
      startTimer: () => 0,
      elapsedMs: () => 1,
      recordProviderCall: () => {},
      log: () => {}
    },
    sanitizeString,
    sanitizeProviderMetricReason: (value) => String(value || "reason").slice(0, 80),
    ProviderRequestError,
    tokenMap: new Map(),
    sessionStore: {},
    reserveVoiceEstimate: () => store.consumeVoiceEstimate("org-demo"),
    releaseVoiceEstimate: () => store.releaseVoiceEstimate("org-demo")
  });

  try {
    failNext = true;
    await routes.handleProviderRequest({ method: "POST", headers: {} }, {}, { action: "extract" });
    assert.equal(captured.status, 502);
    assert.equal((await store.getByOrgId("org-demo")).billing.voiceEstimatesUsedPeriod, 0);

    failNext = false;
    for (let index = 0; index < FREE_VOICE_ESTIMATES_PER_MONTH; index += 1) {
      await routes.handleProviderRequest({ method: "POST", headers: {} }, {}, { action: "extract" });
      assert.equal(captured.status, 200);
    }
    await routes.handleProviderRequest({ method: "POST", headers: {} }, {}, { action: "extract" });
    assert.equal(captured.status, 402);
    assert.equal(captured.body.code, "voice_estimate_limit_reached");
    assert.equal(extractions, FREE_VOICE_ESTIMATES_PER_MONTH + 1);
    assert.equal((await store.getByOrgId("org-demo")).billing.voiceEstimatesUsedPeriod, FREE_VOICE_ESTIMATES_PER_MONTH);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stripe checkout is paid only when payment_status is paid", async () => {
  assert.equal(stripeCheckoutPaymentState({ status: "complete", payment_status: "unpaid" }), "unpaid");
  assert.equal(stripeCheckoutPaymentState({ status: "complete", payment_status: "paid" }), "paid");
  assert.equal(stripeCheckoutPaymentState({ status: "complete" }), "unpaid");
  assert.equal(stripeCheckoutPaymentState({ payment_status: "no_payment_required" }), "paid");

  const unpaid = await checkoutSessionIsPaid({
    checkoutSessionId: "cs_test_unpaid",
    stripeSecretKey: "sk_test_secret",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        id: "cs_test_unpaid",
        status: "complete",
        payment_status: "unpaid",
        metadata: { pendingSignupId: "psu_test" }
      })
    })
  });
  assert.equal(unpaid.ok, false);
  assert.equal(unpaid.code, "payment_pending");

  const paid = await checkoutSessionIsPaid({
    checkoutSessionId: "cs_test_paid",
    pendingSignupId: "psu_test",
    stripeSecretKey: "sk_test_secret",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        id: "cs_test_paid",
        status: "complete",
        payment_status: "paid",
        customer: "cus_paid",
        subscription: "sub_paid",
        metadata: { pendingSignupId: "psu_test" }
      })
    })
  });
  assert.equal(paid.ok, true);
  assert.equal(paid.customerId, "cus_paid");
});

test("abandoned paid checkout does not lock the email, and only a paid event issues a code", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tradeflow-paid-retry-"));
  const store = new FileBackedBillingStore({
    filePath: join(dir, "billing.json")
  });
  const sent = [];
  let payload = {};
  let requestBody = {};
  const writeJson = (_response, status, body) => {
    payload = { status, body };
  };
  const support = createBillingRouteSupport({
    authenticate: () => ({ ok: false, status: 401, error: "Missing bearer token" }),
    resolveRequestOrg: () => ({ ok: false, error: "Missing bearer token" }),
    readJsonBody: async () => requestBody,
    readRawBody: async () => Buffer.from(JSON.stringify(requestBody)),
    writeJson,
    billingStore: store,
    resolveRequestOrigin: () => "https://www.tradeflow-llc.com",
    tokenMap: new Map(),
    sessionStore: { resolveAccessToken: () => ({ ok: false }) },
    deliveryPipeline: {
      getReadinessSnapshot: () => ({ email: { configured: true } }),
      send: async (message) => {
        sent.push(message);
        return { ok: true, provider: "resend" };
      }
    },
    env: { NODE_ENV: "test" }
  });

  try {
    const started = await store.createPendingSignup({
      orgDisplayName: "Retry Shop",
      email: "retry@shop.test",
      planId: "pro",
      interval: "month"
    });
    requestBody = {
      pendingSignupId: started.pendingSignupId,
      code: started.verificationCode
    };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "signup-confirm" });
    assert.equal(payload.status, 200);
    assert.equal(payload.body.accessCode, undefined);
    assert.match(payload.body.note, /email/i);
    const billingSource = await import("node:fs/promises").then((fs) => fs.readFile(
      new URL("../apps/backend/src/routes/billing.js", import.meta.url),
      "utf8"
    ));
    assert.match(billingSource, /signup\?checkout_session_id=\{CHECKOUT_SESSION_ID\}/);
    assert.doesNotMatch(billingSource, /checkout_session_id=\{CHECKOUT_SESSION_ID\}[^"'\\\n]*accessCode/);
    const sessionId = payload.body.checkout.sessionId;
    requestBody = {
      id: "evt_failed",
      type: "checkout.session.async_payment_failed",
      data: {
        object: {
          id: sessionId,
          payment_status: "unpaid",
          metadata: {
            purpose: "saas_subscription",
            pendingSignupId: started.pendingSignupId
          }
        }
      }
    };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "webhook" });
    assert.equal(payload.body.handled, true);
    assert.equal(payload.body.pendingPayment, false);
    assert.equal(sent.length, 0);

    const again = await store.createPendingSignup({
      orgDisplayName: "Retry Shop",
      email: "retry@shop.test",
      planId: "pro"
    });
    assert.equal(again.ok, true, "abandoned checkout must not lock the email");

    requestBody = {
      id: "evt_unpaid",
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId,
          payment_status: "unpaid",
          status: "complete",
          mode: "subscription",
          metadata: {
            purpose: "saas_subscription",
            pendingSignupId: started.pendingSignupId,
            planId: "pro"
          }
        }
      }
    };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "webhook" });
    assert.equal(payload.body.pendingPayment, true);
    assert.equal(sent.length, 0);

    const released = await store.createPendingSignup({
      orgDisplayName: "Retry Shop",
      email: "retry@shop.test",
      planId: "starter"
    });
    assert.equal(released.ok, true);
    requestBody = {
      pendingSignupId: released.pendingSignupId,
      code: released.verificationCode
    };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "signup-confirm" });
    const paidSessionId = payload.body.checkout.sessionId;
    requestBody = {
      id: "evt_paid",
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: {
          id: paidSessionId,
          payment_status: "paid",
          status: "complete",
          mode: "subscription",
          customer: "cus_retry",
          subscription: "sub_retry",
          metadata: {
            purpose: "saas_subscription",
            pendingSignupId: released.pendingSignupId,
            planId: "starter"
          }
        }
      }
    };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "webhook" });
    assert.equal(payload.body.handled, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].message, /tf_/);
    assert.equal(sent[0].message.includes("http"), false);

    const blocked = await store.createPendingSignup({
      orgDisplayName: "Retry Shop",
      email: "retry@shop.test"
    });
    assert.equal(blocked.code, "email_org_exists");

    requestBody = {};
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "signup-claim" });
    assert.equal(payload.status, 422);
    assert.equal(payload.body.code, "claim_required");

    requestBody = { checkoutSessionId: paidSessionId };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "signup-claim" });
    assert.equal(payload.status, 200);
    assert.equal(payload.body.alreadyIssued, true);
    assert.equal(payload.body.emailed, true);

    requestBody = {
      id: "evt_expired",
      type: "checkout.session.expired",
      data: {
        object: {
          id: "cs_missing",
          metadata: { purpose: "saas_subscription", pendingSignupId: "psu_gone" }
        }
      }
    };
    await support.handleBillingRequest({ method: "POST", headers: {} }, {}, { action: "webhook" });
    assert.equal(payload.body.handled, true);

    const kept = await store.deleteAbandonedIncompleteOrg("org-does-not-exist");
    assert.equal(kept.deleted, false);
    assert.equal(store.findPendingByCheckoutSessionId(""), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
