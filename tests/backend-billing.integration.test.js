import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { authHeaders, startBackend } from "./helpers/backend-test-harness.js";

test("billing API, pricing page, and soft gate work end-to-end", async () => {
  const backend = await startBackend({
    seedJobs: [],
    seedBilling: false,
    envOverrides: {
      TRADEFLOW_STRIPE_SECRET_KEY: "",
      NODE_ENV: "test"
    }
  });

  try {
    const pricingPage = await fetch(`${backend.baseUrl}/pricing`);
    assert.equal(pricingPage.status, 200);
    const pricingHtml = await pricingPage.text();
    assert.match(pricingHtml, /\$29\/mo/);
    assert.match(pricingHtml, /\$288\/yr/);
    assert.match(pricingHtml, /Coming soon/);
    assert.match(pricingHtml, /3 voice estimates/);
    assert.doesNotMatch(pricingHtml, /\$49\/mo/);
    assert.doesNotMatch(pricingHtml, /\$99\/mo/);

    const pricingApi = await fetch(`${backend.baseUrl}/api/billing/pricing`);
    assert.equal(pricingApi.status, 200);
    const pricingJson = await pricingApi.json();
    const pro = pricingJson.plans.find((plan) => plan.planId === "pro");
    assert.equal(pro.monthlyCents, 2900);
    assert.equal(pro.annualCents, 28800);
    assert.equal(pro.trialDays, 14);

    const summaryResponse = await fetch(`${backend.baseUrl}/api/billing`, {
      headers: authHeaders()
    });
    assert.equal(summaryResponse.status, 200);
    const summary = await summaryResponse.json();
    assert.equal(summary.billing.billingStatus, "free");
    assert.equal(summary.billing.entitled, true);
    assert.equal(summary.billing.planId, "free");
    assert.equal(summary.billing.planDisplayName, "Free");
    assert.equal(summary.billing.seatLimit, 1);
    assert.equal(summary.billing.smsIncludedMonthly, 100);
    assert.equal(summary.billing.voiceEstimatesIncludedMonthly, 3);
    assert.equal(summary.billing.voiceEstimatesRemaining, 3);
    assert.equal(summary.billing.voiceEstimatesUnlimited, false);

    const checkoutResponse = await fetch(`${backend.baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ planId: "starter", interval: "month" })
    });
    assert.equal(checkoutResponse.status, 200);
    const checkout = await checkoutResponse.json();
    assert.equal(checkout.checkout.purpose, "saas_subscription");
    assert.match(checkout.checkout.checkoutUrl, /simulated-billing-checkout/);
    assert.equal(checkout.billing.planId, "pro");
    assert.equal(checkout.billing.planDisplayName, "Pro");

    const portalResponse = await fetch(`${backend.baseUrl}/api/billing/portal`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({})
    });
    assert.equal(portalResponse.status, 200);
    const portal = await portalResponse.json();
    assert.match(portal.portal.portalUrl, /simulated-billing-portal/);

    const unverified = await fetch(`${backend.baseUrl}/api/billing/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgName: "Test Shop",
        email: "owner@test.shop",
        planId: "pro",
        interval: "year"
      })
    });
    assert.equal(unverified.status, 422);
    assert.equal((await unverified.json()).code, "email_confirmation_required");

    const startedPaid = await fetch(`${backend.baseUrl}/api/billing/signup/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgName: "Test Shop",
        email: "owner@test.shop",
        planId: "pro",
        interval: "year"
      })
    });
    assert.equal(startedPaid.status, 200);
    const startedPaidBody = await startedPaid.json();
    const confirmedPaid = await fetch(`${backend.baseUrl}/api/billing/signup/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pendingSignupId: startedPaidBody.pendingSignupId,
        code: startedPaidBody.devCode
      })
    });
    assert.equal(confirmedPaid.status, 200);
    const confirmedPaidBody = await confirmedPaid.json();
    assert.equal(confirmedPaidBody.accessCode, undefined);
    assert.equal(confirmedPaidBody.orgId, undefined);
    assert.equal(confirmedPaidBody.emailVerified, true);
    assert.match(confirmedPaidBody.checkout.checkoutUrl, /simulated-billing-checkout/);
    const claimed = await fetch(`${backend.baseUrl}/api/billing/signup/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        checkoutSessionId: confirmedPaidBody.checkout.sessionId
      })
    });
    assert.equal(claimed.status, 200);
    const claimedBody = await claimed.json();
    assert.match(claimedBody.accessCode, /^tf_/);
    assert.equal(claimedBody.inviteLink.includes("accessCode="), false);
    const reloaded = await fetch(`${backend.baseUrl}/api/billing/signup/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        checkoutSessionId: confirmedPaidBody.checkout.sessionId
      })
    });
    assert.equal(reloaded.status, 200);
    const reloadedBody = await reloaded.json();
    assert.equal(reloadedBody.alreadyIssued, true);
    assert.equal(reloadedBody.emailed, true);
    assert.equal(reloadedBody.accessCode, undefined);
    const signedIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: claimedBody.accessCode })
    });
    assert.equal(signedIn.status, 200);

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
    const joinHtml = await joinPage.text();
    assert.match(joinHtml, /Join workspace/);
    assert.doesNotMatch(joinHtml, /tf_demo|codeBox|Your access code/);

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
    assert.equal(created.inviteLink.endsWith("/join"), true);
    assert.equal(created.inviteLink.includes("accessCode="), false);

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

test("self-serve free pilot requires email confirmation and blocks duplicate email", async () => {
  const backend = await startBackend({
    seedJobs: [],
    envOverrides: {
      TRADEFLOW_STRIPE_SECRET_KEY: "",
      TRADEFLOW_EMAIL_RESEND_API_KEY: "",
      TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS: "",
      NODE_ENV: "test"
    }
  });

  try {
    const startDenied = await fetch(`${backend.baseUrl}/api/billing/signup/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgName: "No Email Shop" })
    });
    assert.equal(startDenied.status, 422);

    const disposable = await fetch(`${backend.baseUrl}/api/billing/signup/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgName: "Temp Shop",
        email: "owner@mailinator.com"
      })
    });
    assert.equal(disposable.status, 422);

    const start = await fetch(`${backend.baseUrl}/api/billing/signup/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgName: "Self Serve Plumbing",
        email: "owner@selfserve.shop"
      })
    });
    assert.equal(start.status, 200);
    const started = await start.json();
    assert.match(started.pendingSignupId, /^psu_/);
    assert.ok(started.devCode);
    assert.equal(started.email.includes("@"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(started, "orgId"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(started, "accessCode"), false);

    const badConfirm = await fetch(`${backend.baseUrl}/api/billing/signup/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pendingSignupId: started.pendingSignupId,
        code: "000000"
      })
    });
    assert.equal(badConfirm.status, 401);

    const confirm = await fetch(`${backend.baseUrl}/api/billing/signup/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pendingSignupId: started.pendingSignupId,
        code: started.devCode
      })
    });
    assert.equal(confirm.status, 200);
    const created = await confirm.json();
    assert.equal(created.planId, "free");
    assert.equal(created.billingStatus, "free");
    assert.match(created.orgId, /^org_/);
    assert.match(created.accessCode, /^tf_/);

    const signIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: created.accessCode })
    });
    assert.equal(signIn.status, 200);
    const sessionBody = await signIn.json();
    assert.equal(sessionBody.session?.orgId, created.orgId);

    const duplicate = await fetch(`${backend.baseUrl}/api/billing/signup/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgName: "Another Shop",
        email: "owner@selfserve.shop"
      })
    });
    assert.equal(duplicate.status, 409);
    const duplicateBody = await duplicate.json();
    assert.equal(duplicateBody.code, "email_org_exists");

    const signupPage = await fetch(`${backend.baseUrl}/signup`);
    assert.equal(signupPage.status, 200);
    const signupHtml = await signupPage.text();
    assert.match(signupHtml, /Free — 3 voice estimates\/month|Email me a code/);
    assert.match(signupHtml, /\$29\/mo/);
    assert.match(signupHtml, /flex-direction:\s*column/);
    assert.match(signupHtml, /api\.tradeflow-llc\.com/);
  } finally {
    await backend.stop();
  }
});

test("production signup start fails closed when email delivery is not configured", async () => {
  const backend = await startBackend({
    seedJobs: [],
    seedBilling: false,
    envOverrides: {
      NODE_ENV: "production",
      TRADEFLOW_AUTH_TOKENS: JSON.stringify({
        "dev-local-token": { orgId: "org-demo", userId: "user-dev" }
      }),
      TRADEFLOW_EMAIL_RESEND_API_KEY: "",
      TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS: ""
    }
  });
  try {
    const ready = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(ready.status, 503);
    const readyBody = await ready.json();
    assert.equal(readyBody.ready, false);
    assert.equal(readyBody.signupEmailReady, false);
    assert.equal(readyBody.emailConfigured, false);

    const start = await fetch(`${backend.baseUrl}/api/billing/signup/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgName: "No Mail", email: "owner@nomail.shop" })
    });
    assert.equal(start.status, 503);
    assert.equal((await start.json()).code, "email_not_configured");
  } finally {
    await backend.stop();
  }
});

test("members cannot wipe org data or change billing; owners and static tokens still can", async () => {
  let backend = await startBackend({
    seedJobs: [{ id: "job-keep", status: "draft", customer: { name: "Ada" } }],
    envOverrides: {
      NODE_ENV: "test",
      TRADEFLOW_ONBOARDING_ADMIN_TOKEN: "test-onboarding-admin-token"
    }
  });

  function sessionHeaders(session) {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.accessToken}`,
      "x-tradeflow-org": session.orgId
    };
  }

  try {
    const bootstrap = await fetch(`${backend.baseUrl}/api/billing/onboard`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-onboarding-admin-token"
      },
      body: JSON.stringify({ orgName: "Gated Shop", email: "gated@shop.test" })
    });
    assert.equal(bootstrap.status, 200);
    const created = await bootstrap.json();

    // Free is one seat. This test needs a member, so raise the stored limit
    // the way a legacy workspace would, then reload the API.
    await backend.stop({ cleanup: false });
    const billingPath = `${backend.workspace.dataFile}.billing.json`;
    const billingFile = JSON.parse(await readFile(billingPath, "utf8"));
    const gated = billingFile.orgs.find((org) => org.orgId === created.orgId);
    gated.seatLimit = 2;
    await writeFile(billingPath, JSON.stringify(billingFile));
    backend = await startBackend({
      workspace: backend.workspace,
      initializeDataFile: false,
      seedBilling: false,
      envOverrides: {
        NODE_ENV: "test",
        TRADEFLOW_ONBOARDING_ADMIN_TOKEN: "test-onboarding-admin-token"
      }
    });

    const ownerSignIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: created.accessCode })
    });
    assert.equal(ownerSignIn.status, 200);
    const ownerSession = (await ownerSignIn.json()).session;

    const invite = await fetch(`${backend.baseUrl}/api/members`, {
      method: "POST",
      headers: sessionHeaders(ownerSession),
      body: JSON.stringify({ displayName: "Crew" })
    });
    assert.equal(invite.status, 200);
    const invited = await invite.json();

    const memberSignIn = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessCode: invited.accessCode })
    });
    assert.equal(memberSignIn.status, 200);
    const memberSession = (await memberSignIn.json()).session;

    const jobs = await fetch(`${backend.baseUrl}/api/jobs`, {
      headers: sessionHeaders(memberSession)
    });
    assert.equal(jobs.status, 200);

    for (const [method, path] of [
      ["DELETE", "/api/orgs/data"],
      ["POST", "/api/orgs/data/retention"],
      ["POST", "/api/billing/checkout"],
      ["POST", "/api/billing/portal"]
    ]) {
      const denied = await fetch(`${backend.baseUrl}${path}`, {
        method,
        headers: sessionHeaders(memberSession),
        body: method === "DELETE" ? undefined : JSON.stringify({ planId: "starter", interval: "month" })
      });
      assert.equal(denied.status, 403, `${method} ${path}`);
      const body = await denied.json();
      assert.equal(body.code, "owner_required");
    }

    const ownerCheckout = await fetch(`${backend.baseUrl}/api/billing/checkout`, {
      method: "POST",
      headers: sessionHeaders(ownerSession),
      body: JSON.stringify({ planId: "starter", interval: "month" })
    });
    assert.equal(ownerCheckout.status, 200);

    const staticWipe = await fetch(`${backend.baseUrl}/api/orgs/data`, {
      method: "DELETE",
      headers: authHeaders()
    });
    assert.equal(staticWipe.status, 200);
  } finally {
    await backend.stop();
  }
});
