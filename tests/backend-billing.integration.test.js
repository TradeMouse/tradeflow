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
