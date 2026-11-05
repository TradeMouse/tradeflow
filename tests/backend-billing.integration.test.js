import assert from "node:assert/strict";
import test from "node:test";
import { authHeaders, startBackend } from "./helpers/backend-test-harness.js";

test("billing API, pricing page, and soft gate work end-to-end", async () => {
  const backend = await startBackend({
    seedJobs: [],
    envOverrides: {
      TRADEFLOW_STRIPE_SECRET_KEY: "",
      NODE_ENV: "test"
    }
  });

  try {
    const pricingPage = await fetch(`${backend.baseUrl}/pricing`);
    assert.equal(pricingPage.status, 200);
    const pricingHtml = await pricingPage.text();
    assert.match(pricingHtml, /Starter/);
    assert.match(pricingHtml, /\$49/);

    const pricingApi = await fetch(`${backend.baseUrl}/api/billing/pricing`);
    assert.equal(pricingApi.status, 200);
    const pricingJson = await pricingApi.json();
    assert.equal(pricingJson.plans[0].monthlyCents, 4900);

    const summaryResponse = await fetch(`${backend.baseUrl}/api/billing`, {
      headers: authHeaders()
    });
    assert.equal(summaryResponse.status, 200);
    const summary = await summaryResponse.json();
    assert.equal(summary.billing.billingStatus, "free");
    assert.equal(summary.billing.entitled, true);

    const checkoutResponse = await fetch(`${backend.baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ planId: "starter", interval: "month" })
    });
    assert.equal(checkoutResponse.status, 200);
    const checkout = await checkoutResponse.json();
    assert.equal(checkout.checkout.purpose, "saas_subscription");
    assert.match(checkout.checkout.checkoutUrl, /simulated-billing-checkout/);

    const portalResponse = await fetch(`${backend.baseUrl}/api/billing/portal`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({})
    });
    assert.equal(portalResponse.status, 200);
    const portal = await portalResponse.json();
    assert.match(portal.portal.portalUrl, /simulated-billing-portal/);

    const signupResponse = await fetch(`${backend.baseUrl}/api/billing/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgName: "Test Shop",
        email: "owner@test.shop",
        planId: "pro",
        interval: "year"
      })
    });
    assert.equal(signupResponse.status, 200);
    const signup = await signupResponse.json();
    assert.match(signup.orgId, /^org_/);
    assert.match(signup.accessCode, /^tf_/);
    assert.ok(signup.checkout?.checkoutUrl);

    const signupPage = await fetch(`${backend.baseUrl}/signup`);
    assert.equal(signupPage.status, 200);
    assert.match(await signupPage.text(), /Create your workspace/);
  } finally {
    await backend.stop();
  }
});

test("operator onboard creates free pilot and issues redeemable access code", async () => {
  const adminToken = "test-onboarding-admin-token";
  const backend = await startBackend({
    seedJobs: [],
    envOverrides: {
      TRADEFLOW_STRIPE_SECRET_KEY: "",
      TRADEFLOW_ONBOARDING_ADMIN_TOKEN: adminToken,
      NODE_ENV: "test"
    }
  });

  try {
    const denied = await fetch(`${backend.baseUrl}/api/billing/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgName: "Denied Shop" })
    });
    assert.equal(denied.status, 401);

    const onboardPage = await fetch(`${backend.baseUrl}/onboard`);
    assert.equal(onboardPage.status, 200);
    assert.match(await onboardPage.text(), /Onboard a client/);

    const joinPage = await fetch(`${backend.baseUrl}/join?accessCode=tf_demo`);
    assert.equal(joinPage.status, 200);
    assert.match(await joinPage.text(), /Join workspace/);

    const createResponse = await fetch(`${backend.baseUrl}/api/billing/onboard`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        orgName: "Pilot Plumbing",
        email: "pilot@shop.test",
        note: "kickoff"
      })
    });
    assert.equal(createResponse.status, 200);
    const created = await createResponse.json();
    assert.equal(created.created, true);
    assert.equal(created.planId, "free");
    assert.equal(created.billingStatus, "free");
    assert.match(created.orgId, /^org_/);
    assert.match(created.accessCode, /^tf_/);
    assert.match(created.inviteLink, /\/join\?accessCode=/);

    const signIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: created.accessCode })
    });
    assert.equal(signIn.status, 200);
    const sessionBody = await signIn.json();
    assert.equal(sessionBody.session?.orgId, created.orgId);
    assert.ok(sessionBody.session?.accessToken);

    const reissueResponse = await fetch(`${backend.baseUrl}/api/billing/onboard`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ reissueForOrgId: created.orgId })
    });
    assert.equal(reissueResponse.status, 200);
    const reissued = await reissueResponse.json();
    assert.equal(reissued.reissued, true);
    assert.equal(reissued.orgId, created.orgId);
    assert.notEqual(reissued.accessCode, created.accessCode);

    const oldCodeSignIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: created.accessCode })
    });
    assert.equal(oldCodeSignIn.status, 401);

    const newCodeSignIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: reissued.accessCode })
    });
    assert.equal(newCodeSignIn.status, 200);
  } finally {
    await backend.stop();
  }
});
