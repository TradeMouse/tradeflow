import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  billingGateDeniedPayload,
  evaluateEntitlement
} from "../billing/entitlements.js";
import {
  canonicalizePlanId,
  checkoutTrialDays,
  isPurchasablePlanId,
  legacyStarterStripePriceIds,
  publicPricingPayload,
  resolvePlanCatalogEntry,
  resolveSmsMeteredPriceId,
  resolveStripePriceId,
  SMS_OVERAGE_UNIT_AMOUNT_CENTS
} from "../billing/plans.js";
import {
  countOccupiedSeats,
  maskEmail
} from "../storage/file-backed-billing-store.js";
import { sanitizeString } from "../sanitize-string.js";

const SAAS_PURPOSE = "saas_subscription";

export function createBillingRouteSupport({
  authenticate,
  resolveRequestOrg,
  readJsonBody,
  readRawBody,
  writeJson,
  billingStore,
  resolveRequestOrigin,
  sanitizeString: sanitize = sanitizeString,
  now = () => new Date(),
  tokenMap,
  sessionStore,
  stripeSecretKey = process.env.TRADEFLOW_STRIPE_SECRET_KEY || "",
  stripeWebhookSecret = process.env.TRADEFLOW_STRIPE_WEBHOOK_SECRET || "",
  stripeApiBaseUrl = process.env.TRADEFLOW_STRIPE_API_BASE_URL || "https://api.stripe.com/v1",
  billingSuccessUrl = process.env.TRADEFLOW_BILLING_SUCCESS_URL || "",
  billingCancelUrl = process.env.TRADEFLOW_BILLING_CANCEL_URL || "",
  onboardingAdminToken = process.env.TRADEFLOW_ONBOARDING_ADMIN_TOKEN || "",
  deliveryPipeline = null,
  fetchImpl = globalThis.fetch,
  createCheckoutSession = createSaasCheckoutSession,
  createPortalSession = createBillingPortalSession,
  reportSmsOverage = reportSmsOverageUsage,
  env = process.env
} = {}) {
  function buildJoinLink(request) {
    const configured = sanitize(env?.TRADEFLOW_PUBLIC_APP_BASE_URL, 2_000);
    const origin = configured
      || (typeof resolveRequestOrigin === "function" ? resolveRequestOrigin(request) : "");
    return `${String(origin || "http://localhost").replace(/\/$/, "")}/join`;
  }

  function parseBillingRoute(pathname) {
    if (pathname === "/api/billing") {
      return { action: "summary" };
    }
    if (pathname === "/api/billing/checkout") {
      return { action: "checkout" };
    }
    if (pathname === "/api/billing/portal") {
      return { action: "portal" };
    }
    if (pathname === "/api/billing/signup/start") {
      return { action: "signup-start" };
    }
    if (pathname === "/api/billing/signup/confirm") {
      return { action: "signup-confirm" };
    }
    if (pathname === "/api/billing/signup/claim") {
      return { action: "signup-claim" };
    }
    if (pathname === "/api/billing/signup") {
      return { action: "signup" };
    }
    if (pathname === "/api/billing/onboard") {
      return { action: "onboard" };
    }
    if (pathname === "/api/billing/pricing") {
      return { action: "pricing" };
    }
    if (pathname === "/api/billing/webhook") {
      return { action: "webhook" };
    }
    return null;
  }

  async function handleBillingRequest(request, response, { action, requestContext } = {}) {
    switch (action) {
      case "summary":
        await handleBillingSummary(request, response);
        return;
      case "checkout":
        await handleBillingCheckout(request, response, { requestContext });
        return;
      case "portal":
        await handleBillingPortal(request, response, { requestContext });
        return;
      case "signup-start":
        await handleBillingSignupStart(request, response, { requestContext });
        return;
      case "signup-confirm":
        await handleBillingSignupConfirm(request, response, { requestContext });
        return;
      case "signup-claim":
        await handleBillingSignupClaim(request, response);
        return;
      case "signup":
        await handleBillingSignup(request, response, { requestContext });
        return;
      case "onboard":
        await handleOperatorOnboard(request, response);
        return;
      case "pricing":
        handlePublicPricing(request, response);
        return;
      case "webhook":
        await handleBillingWebhook(request, response);
        return;
      default:
        writeJson(response, 404, { error: "Not found" });
    }
  }

  function presentedBearerToken(request) {
    const authorization = request?.headers?.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
      return "";
    }
    return authorization.slice("Bearer ".length).trim();
  }

  async function assertOrgOwner(request) {
    const auth = authenticate(request, tokenMap, sessionStore);
    if (!auth.ok) {
      return { ok: false, status: auth.status, error: auth.error };
    }

    const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
    if (!orgResolution.ok) {
      return { ok: false, status: 403, error: orgResolution.error };
    }

    const bearer = presentedBearerToken(request);
    if (bearer && tokenMap?.has(bearer)) {
      return {
        ok: true,
        orgId: orgResolution.orgId,
        principal: auth.principal,
        via: "static_token"
      };
    }

    await billingStore.warm?.();
    const actor = billingStore.findMemberForPrincipal?.(orgResolution.orgId, auth.principal.userId) || null;
    if (actor?.role === "owner" && actor.status !== "revoked") {
      return {
        ok: true,
        orgId: orgResolution.orgId,
        principal: auth.principal,
        actor
      };
    }

    const existing = await billingStore.getByOrgId(orgResolution.orgId);
    const signupUserId = existing.billing?.signupUserId || "user-owner";
    if (!actor && (auth.principal.userId === signupUserId || auth.principal.userId === "user-owner")) {
      return {
        ok: true,
        orgId: orgResolution.orgId,
        principal: auth.principal,
        via: "signup_owner"
      };
    }

    return {
      ok: false,
      status: 403,
      error: "Only workspace owners can do that",
      code: "owner_required"
    };
  }

  async function assertOrgEntitled(request, { feature } = {}) {
    const auth = authenticate(request, tokenMap, sessionStore);
    if (!auth.ok) {
      return { ok: false, status: auth.status, body: { error: auth.error } };
    }

    const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
    if (!orgResolution.ok) {
      return { ok: false, status: 403, body: { error: orgResolution.error } };
    }

    const existing = await billingStore.getByOrgId(orgResolution.orgId);
    const entitlement = evaluateEntitlement(existing.billing, { now });
    if (!entitlement.entitled) {
      return {
        ok: false,
        status: 402,
        body: billingGateDeniedPayload(entitlement, feature)
      };
    }

    return {
      ok: true,
      orgId: orgResolution.orgId,
      principal: auth.principal,
      billing: existing.billing,
      entitlement
    };
  }

  async function handleBillingSummary(request, response) {
    if (request.method !== "GET") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    const auth = authenticate(request, tokenMap, sessionStore);
    if (!auth.ok) {
      writeJson(response, auth.status, { error: auth.error });
      return;
    }

    const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
    if (!orgResolution.ok) {
      writeJson(response, 403, { error: orgResolution.error });
      return;
    }

    const existing = await billingStore.getByOrgId(orgResolution.orgId);
    const entitlement = evaluateEntitlement(existing.billing, { now });
    writeJson(response, 200, {
      billing: toPublicBillingSummary(existing.billing, entitlement),
      persistence: existing.persistence
    });
  }

  async function handleBillingCheckout(request, response, { requestContext } = {}) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    const owner = await assertOrgOwner(request);
    if (!owner.ok) {
      writeJson(response, owner.status, { error: owner.error, code: owner.code });
      return;
    }
    const orgResolution = { orgId: owner.orgId };

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const requestedPlanId = sanitize(payload?.planId, 32)?.toLowerCase() || "pro";
    const planId = canonicalizePlanId(requestedPlanId, { fallback: "" });
    const interval = sanitize(payload?.interval, 16)?.toLowerCase() || "month";
    if (!isPurchasablePlanId(planId)) {
      writeJson(response, 422, { error: "Checkout requires planId pro" });
      return;
    }

    const priceId = resolveStripePriceId(planId, interval, env);
    if (!String(stripeSecretKey || "").trim()) {
      // Simulated path for local/dev without Stripe keys
      const ensured = await billingStore.getByOrgId(orgResolution.orgId);
      const origin = typeof resolveRequestOrigin === "function"
        ? resolveRequestOrigin(request)
        : "http://localhost";
      const simulated = await createCheckoutSession({
        orgId: orgResolution.orgId,
        planId,
        interval,
        priceId: priceId || `price_sim_${planId}_${interval}`,
        customerId: ensured.billing?.stripeCustomerId || "",
        billingEmail: sanitize(payload?.email, 320) || ensured.billing?.billingEmail || "",
        origin,
        stripeSecretKey: "",
        successUrl: billingSuccessUrl,
        cancelUrl: billingCancelUrl,
        trialPeriodDays: checkoutTrialDays({
          planId,
          hasSubscription: Boolean(ensured.billing?.stripeSubscriptionId)
        }),
        fetchImpl,
        now
      });

      await billingStore.upsert(orgResolution.orgId, {
        planId,
        billingStatus: ensured.billing?.billingStatus === "active" ? "active" : "incomplete",
        billingEmail: sanitize(payload?.email, 320) || ensured.billing?.billingEmail || "",
        seatLimit: resolvePlanCatalogEntry(planId).seatLimit,
        smsIncludedMonthly: resolvePlanCatalogEntry(planId).smsIncludedMonthly
      });

      writeJson(response, 200, {
        checkout: simulated,
        billing: toPublicBillingSummary(
          (await billingStore.getByOrgId(orgResolution.orgId)).billing,
          evaluateEntitlement((await billingStore.getByOrgId(orgResolution.orgId)).billing, { now })
        )
      });
      return;
    }

    if (!priceId) {
      writeJson(response, 503, {
        error: `Stripe price id is not configured for ${planId}/${interval}`
      });
      return;
    }

    const ensured = await billingStore.getByOrgId(orgResolution.orgId);
    const currentBilling = ensured.billing || {};

    const origin = typeof resolveRequestOrigin === "function"
      ? resolveRequestOrigin(request)
      : "http://localhost";
    const billingEmail = sanitize(payload?.email, 320) || currentBilling.billingEmail || "";

    let customerId = currentBilling.stripeCustomerId || "";
    try {
      if (!customerId) {
        customerId = await createStripeCustomer({
          orgId: orgResolution.orgId,
          email: billingEmail,
          name: currentBilling.orgDisplayName || orgResolution.orgId,
          stripeSecretKey,
          stripeApiBaseUrl,
          fetchImpl
        });
        await billingStore.upsert(orgResolution.orgId, {
          stripeCustomerId: customerId,
          billingEmail
        });
      }

      const checkout = await createCheckoutSession({
        orgId: orgResolution.orgId,
        planId,
        interval,
        priceId,
        customerId,
        billingEmail,
        origin,
        stripeSecretKey,
        stripeApiBaseUrl,
        successUrl: billingSuccessUrl,
        cancelUrl: billingCancelUrl,
        smsMeteredPriceId: resolveSmsMeteredPriceId(env),
        trialPeriodDays: checkoutTrialDays({
          planId,
          hasSubscription: Boolean(ensured.billing?.stripeSubscriptionId)
        }),
        fetchImpl,
        now,
        requestContext
      });

      await billingStore.upsert(orgResolution.orgId, {
        planId,
        billingStatus: "incomplete",
        billingEmail,
        stripeCustomerId: customerId,
        seatLimit: resolvePlanCatalogEntry(planId).seatLimit,
        smsIncludedMonthly: resolvePlanCatalogEntry(planId).smsIncludedMonthly
      });

      const latest = await billingStore.getByOrgId(orgResolution.orgId);
      writeJson(response, 200, {
        checkout,
        billing: toPublicBillingSummary(
          latest.billing,
          evaluateEntitlement(latest.billing, { now })
        )
      });
    } catch (error) {
      writeJson(response, 502, {
        error: sanitize(error?.message, 512) || "Billing checkout provider failed"
      });
    }
  }

  async function handleBillingPortal(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    const owner = await assertOrgOwner(request);
    if (!owner.ok) {
      writeJson(response, owner.status, { error: owner.error, code: owner.code });
      return;
    }
    const orgResolution = { orgId: owner.orgId };

    const ensured = await billingStore.getByOrgId(orgResolution.orgId);
    if (!ensured.billing) {
      writeJson(response, 404, { error: "No billing account for this workspace" });
      return;
    }

    const origin = typeof resolveRequestOrigin === "function"
      ? resolveRequestOrigin(request)
      : "http://localhost";

    try {
      let customerId = ensured.billing.stripeCustomerId || "";
      if (!customerId && String(stripeSecretKey || "").trim()) {
        customerId = await createStripeCustomer({
          orgId: orgResolution.orgId,
          email: ensured.billing.billingEmail || "",
          name: ensured.billing.orgDisplayName || orgResolution.orgId,
          stripeSecretKey,
          stripeApiBaseUrl,
          fetchImpl
        });
        await billingStore.upsert(orgResolution.orgId, {
          stripeCustomerId: customerId
        });
      }

      const portal = await createPortalSession({
        orgId: orgResolution.orgId,
        customerId,
        origin,
        stripeSecretKey,
        stripeApiBaseUrl,
        returnUrl: billingSuccessUrl || `${String(origin).replace(/\/$/, "")}/billing/manage`,
        fetchImpl,
        now
      });

      writeJson(response, 200, { portal });
    } catch (error) {
      writeJson(response, 502, {
        error: sanitize(error?.message, 512) || "Billing portal provider failed"
      });
    }
  }

  async function handleBillingSignupStart(request, response, { requestContext } = {}) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const emailConfigured = Boolean(deliveryPipeline?.getReadinessSnapshot?.().email?.configured);
    const production = String(env?.NODE_ENV || "").trim().toLowerCase() === "production";
    if (production && !emailConfigured) {
      writeJson(response, 503, {
        error: "Email delivery is not configured. Signup cannot send a confirmation code.",
        code: "email_not_configured"
      });
      return;
    }

    const orgDisplayName = sanitize(payload?.orgName || payload?.orgDisplayName, 256) || "";
    const billingEmail = sanitize(payload?.email || payload?.billingEmail, 320) || "";
    const clientKey = resolveSignupClientKey(request, requestContext, sanitize);

    const requestedPlan = sanitize(payload?.planId, 32)?.toLowerCase() || "free";
    const requestedInterval = sanitize(payload?.interval, 16)?.toLowerCase() || "month";
    const planId = requestedPlan === "free"
      ? "free"
      : canonicalizePlanId(requestedPlan, { fallback: "" });
    if (requestedPlan !== "free" && !isPurchasablePlanId(planId)) {
      writeJson(response, 422, { error: "Signup plan must be free or pro", code: "plan_invalid" });
      return;
    }
    const pending = await billingStore.createPendingSignup({
      orgDisplayName,
      email: billingEmail,
      planId,
      interval: requestedInterval,
      clientKey
    });
    if (!pending.ok) {
      writeJson(response, pending.status || 503, {
        error: pending.error || "Unable to start signup",
        code: pending.code || undefined
      });
      return;
    }

    const message = [
      "Your Tradeflow confirmation code is:",
      pending.verificationCode,
      "",
      "Enter this code in the app to create your free workspace.",
      "It expires in 15 minutes. If you did not request this, ignore this email."
    ].join("\n");

    let delivery = { ok: true, provider: "simulated", channel: "email" };
    if (deliveryPipeline && typeof deliveryPipeline.send === "function") {
      delivery = await deliveryPipeline.send({
        channel: "email",
        recipient: pending.email,
        message,
        idempotencyKey: `signup-verify:${pending.pendingSignupId}`
      });
    }

    if (!delivery?.ok) {
      if (typeof billingStore.cancelPendingSignup === "function") {
        await billingStore.cancelPendingSignup(pending.pendingSignupId);
      }
      writeJson(response, 502, {
        error: sanitize(delivery?.error, 512) || "Unable to send confirmation email",
        code: "email_send_failed"
      });
      return;
    }

    const body = {
      pendingSignupId: pending.pendingSignupId,
      email: pending.emailMasked || maskEmail(pending.email),
      orgDisplayName: pending.orgDisplayName,
      expiresAt: pending.expiresAt,
      deliveryProvider: delivery.provider || "simulated",
      note: "We emailed a confirmation code. Enter it to create your free workspace."
    };

    // Tests / local ops without Resend: return the code so flows stay automatable.
    if (shouldReturnSignupDevCode(env)) {
      body.devCode = pending.verificationCode;
    }

    writeJson(response, 200, body);
  }

  async function handleBillingSignupConfirm(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const begun = await billingStore.beginConfirmPendingSignup({
      pendingSignupId: payload?.pendingSignupId,
      code: payload?.code || payload?.verificationCode
    });
    if (!begun.ok) {
      writeJson(response, begun.status || 503, {
        error: begun.error || "Unable to confirm signup",
        code: begun.code || undefined,
        attemptsRemaining: begun.attemptsRemaining
      });
      return;
    }

    const pendingSignupId = begun.pendingSignupId;
    const orgDisplayName = begun.orgDisplayName;
    const billingEmail = begun.email;
    const confirmedPlanId = isPurchasablePlanId(begun.planId)
      ? canonicalizePlanId(begun.planId)
      : "free";
    const confirmedInterval = begun.interval === "year" ? "year" : "month";
    const plan = resolvePlanCatalogEntry(confirmedPlanId);

    try {
      if (confirmedPlanId !== "free") {
        await finishPaidSignupCheckout(response, {
          request,
          pendingSignupId,
          orgDisplayName,
          billingEmail,
          planId: confirmedPlanId,
          interval: confirmedInterval
        });
        return;
      }

      let orgId = sanitize(begun.existingOrgId, 128) || "";
      let createdNew = false;
      if (!orgId) {
        orgId = buildSignupOrgId(orgDisplayName);
        const created = await billingStore.upsert(orgId, {
          billingStatus: "free",
          planId: "free",
          orgDisplayName,
          billingEmail,
          seatLimit: plan.seatLimit,
          smsIncludedMonthly: plan.smsIncludedMonthly
        });
        if (!created.ok) {
          await billingStore.abortPendingSignupConfirm(pendingSignupId);
          writeJson(response, created.status || 503, {
            error: created.error || "Unable to create pilot billing record"
          });
          return;
        }
        createdNew = true;
      }

      const access = await billingStore.issueSignupAccessCode(orgId);
      if (!access.ok) {
        await billingStore.abortPendingSignupConfirm(pendingSignupId);
        writeJson(response, access.status || 503, {
          error: access.error || "Unable to issue access code"
        });
        return;
      }

      await billingStore.finishPendingSignup(pendingSignupId);

      const inviteLink = buildJoinLink(request);

      writeJson(response, 200, {
        orgId,
        accessCode: access.accessCode,
        inviteLink,
        created: createdNew,
        recovered: !createdNew,
        planId: "free",
        billingStatus: "free",
        orgDisplayName: access.billing?.orgDisplayName || orgDisplayName,
        billingEmail: access.billing?.billingEmail || billingEmail,
        note: "Workspace created. Open Tradeflow and join with this access code — or the app can sign you in automatically.",
        billing: {
          orgId: access.billing?.orgId || orgId,
          planId: "free",
          billingStatus: "free",
          orgDisplayName: access.billing?.orgDisplayName || orgDisplayName,
          billingEmail: access.billing?.billingEmail || billingEmail,
          seatLimit: access.billing?.seatLimit || plan.seatLimit
        }
      });
    } catch (error) {
      await billingStore.abortPendingSignupConfirm(pendingSignupId);
      writeJson(response, 500, {
        error: sanitize(error?.message, 512) || "Signup confirmation failed"
      });
    }
  }

  async function handleOperatorOnboard(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    const adminAuth = assertOnboardingAdmin(request, onboardingAdminToken);
    if (!adminAuth.ok) {
      writeJson(response, adminAuth.status, { error: adminAuth.error });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const reissueForOrgId = sanitize(payload?.reissueForOrgId, 128) || "";
    const orgDisplayName = sanitize(payload?.orgName || payload?.orgDisplayName, 256) || "";
    const billingEmail = sanitize(payload?.email || payload?.billingEmail, 320) || "";
    const contactNote = sanitize(payload?.note || payload?.contactName, 256) || "";

    let orgId = "";
    let createdNew = false;

    if (reissueForOrgId) {
      const existing = await billingStore.getByOrgId(reissueForOrgId);
      if (!existing.billing) {
        writeJson(response, 404, { error: "Org not found for access-code reissue" });
        return;
      }
      orgId = existing.billing.orgId;
      const patch = {};
      if (orgDisplayName) {
        patch.orgDisplayName = orgDisplayName;
      }
      if (billingEmail) {
        patch.billingEmail = billingEmail;
      }
      if (Object.keys(patch).length > 0) {
        const updated = await billingStore.upsert(orgId, patch);
        if (!updated.ok) {
          writeJson(response, updated.status || 503, {
            error: updated.error || "Unable to update pilot billing record"
          });
          return;
        }
      }
    } else {
      if (!orgDisplayName) {
        writeJson(response, 422, {
          error: "Onboard requires orgName, or reissueForOrgId to rotate an existing code"
        });
        return;
      }

      orgId = buildSignupOrgId(orgDisplayName);
      const plan = resolvePlanCatalogEntry("free");
      const created = await billingStore.upsert(orgId, {
        billingStatus: "free",
        planId: "free",
        orgDisplayName,
        billingEmail,
        seatLimit: plan.seatLimit,
        smsIncludedMonthly: plan.smsIncludedMonthly
      });
      if (!created.ok) {
        writeJson(response, created.status || 503, {
          error: created.error || "Unable to create pilot billing record"
        });
        return;
      }
      createdNew = true;
    }

    const access = await billingStore.issueSignupAccessCode(orgId);
    if (!access.ok) {
      writeJson(response, access.status || 503, {
        error: access.error || "Unable to issue access code"
      });
      return;
    }

    const inviteLink = buildJoinLink(request);

    writeJson(response, 200, {
      orgId,
      accessCode: access.accessCode,
      inviteLink,
      created: createdNew,
      reissued: !createdNew,
      planId: access.billing?.planId || "free",
      billingStatus: access.billing?.billingStatus || "free",
      orgDisplayName: access.billing?.orgDisplayName || orgDisplayName,
      billingEmail: access.billing?.billingEmail || billingEmail,
      note: createdNew
        ? "Free workspace created. Share the access code once — the mobile app redeems it via Join Workspace."
        : "Access code rotated. Previous codes for this org no longer work.",
      operatorNote: contactNote || undefined,
      billing: {
        orgId: access.billing?.orgId || orgId,
        planId: access.billing?.planId || "free",
        billingStatus: access.billing?.billingStatus || "free",
        orgDisplayName: access.billing?.orgDisplayName || orgDisplayName,
        billingEmail: access.billing?.billingEmail || billingEmail
      }
    });
  }

  async function finishPaidSignupCheckout(response, {
    request,
    pendingSignupId,
    orgDisplayName,
    billingEmail,
    planId,
    interval
  }) {
    const purchasablePlanId = canonicalizePlanId(planId, { fallback: "" });
    if (!isPurchasablePlanId(purchasablePlanId)) {
      writeJson(response, 422, { error: "Signup requires planId pro", code: "plan_invalid" });
      return;
    }
    planId = purchasablePlanId;
    const origin = typeof resolveRequestOrigin === "function"
      ? resolveRequestOrigin(request)
      : "http://localhost";
    const base = String(origin || "http://localhost").replace(/\/$/, "");
    const priceId = resolveStripePriceId(planId, interval, env);
    try {
      let customerId = "";
      if (String(stripeSecretKey || "").trim()) {
        customerId = await createStripeCustomer({
          orgId: "",
          email: billingEmail,
          name: orgDisplayName,
          stripeSecretKey,
          stripeApiBaseUrl,
          fetchImpl
        });
      }
      const checkout = await createCheckoutSession({
        orgId: "",
        signupPendingId: pendingSignupId,
        planId,
        interval,
        priceId: priceId || `price_sim_${planId}_${interval}`,
        customerId,
        billingEmail,
        origin,
        stripeSecretKey,
        stripeApiBaseUrl,
        successUrl: `${base}/signup?checkout_session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${base}/signup?checkout=cancelled`,
        smsMeteredPriceId: resolveSmsMeteredPriceId(env),
        trialPeriodDays: checkoutTrialDays({ planId, hasSubscription: false }),
        fetchImpl,
        now
      });
      const stored = await billingStore.markAwaitingPayment(pendingSignupId, {
        checkoutSessionId: checkout.sessionId || "",
        stripeCustomerId: customerId
      });
      if (!stored.ok) {
        await billingStore.abortPendingSignupConfirm(pendingSignupId);
        writeJson(response, stored.status || 503, { error: stored.error || "Unable to store checkout" });
        return;
      }
      writeJson(response, 200, {
        pendingSignupId,
        checkout,
        emailVerified: true,
        planId,
        billingStatus: "awaiting_payment",
        pricing: publicPricingPayload(),
        note: "Email verified. Complete checkout to receive an access code. Closing this page does not use up the email address. After payment, the code is emailed and shown on the return page."
      });
    } catch (error) {
      await billingStore.abortPendingSignupConfirm(pendingSignupId);
      writeJson(response, 502, {
        error: sanitize(error?.message, 512) || "Signup checkout failed"
      });
    }
  }

  async function handleBillingSignup(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    writeJson(response, 422, {
      error: "Paid and free signup both require a verified email via /api/billing/signup/start then /confirm. An access code is issued only after a free confirm, or after paid checkout is claimed.",
      code: "email_confirmation_required"
    });
  }

  async function emailSignupAccessCode({ email, accessCode, orgId }) {
    const message = [
      "Your Tradeflow access code is:",
      accessCode,
      "",
      "Open the Tradeflow app, go to App Setup, and paste this code.",
      "The code is not included in any link. Keep it until you have signed in."
    ].join("\n");
    if (!deliveryPipeline || typeof deliveryPipeline.send !== "function") {
      return { ok: false, provider: "unconfigured" };
    }
    return deliveryPipeline.send({
      channel: "email",
      recipient: email,
      message,
      idempotencyKey: `signup-access:${orgId}`
    });
  }

  const paidSignupLocks = new Set();

  async function fulfillPaidSignup({
    checkoutSessionId,
    pending,
    stripeCustomerId = "",
    stripeSubscriptionId = "",
    billingStatus = "active"
  }) {
    if (paidSignupLocks.has(checkoutSessionId)) {
      return { ok: false, status: 409, code: "claim_in_flight", error: "Checkout is already being confirmed." };
    }
    paidSignupLocks.add(checkoutSessionId);
    try {
      return await fulfillPaidSignupUnlocked({
        checkoutSessionId,
        pending,
        stripeCustomerId,
        stripeSubscriptionId,
        billingStatus
      });
    } finally {
      paidSignupLocks.delete(checkoutSessionId);
    }
  }

  async function fulfillPaidSignupUnlocked({
    checkoutSessionId,
    pending,
    stripeCustomerId = "",
    stripeSubscriptionId = "",
    billingStatus = "active"
  }) {
    const existing = await billingStore.findByPendingCheckoutSessionId(checkoutSessionId);
    if (existing.billing?.signupAccessCodeIssuedAt) {
      const retained = existing.billing.pendingAccessCodeDelivery || "";
      let emailed = !retained;
      if (retained) {
        const delivery = await emailSignupAccessCode({
          email: existing.billing.billingEmail,
          accessCode: retained,
          orgId: existing.billing.orgId
        });
        if (delivery?.ok) {
          await billingStore.upsert(existing.billing.orgId, { pendingAccessCodeDelivery: "" });
          emailed = true;
        }
      }
      return {
        ok: true,
        status: 200,
        alreadyIssued: true,
        orgId: existing.billing.orgId,
        accessCode: retained,
        emailed,
        emailMasked: maskEmail(existing.billing.billingEmail)
      };
    }

    if (!pending || pending.status !== "awaiting_payment") {
      return {
        ok: false,
        status: 404,
        code: "claim_not_found",
        error: "Checkout session not found or no longer valid."
      };
    }

    const orgId = buildSignupOrgId(pending.orgDisplayName);
    const plan = resolvePlanCatalogEntry(pending.planId);
    const created = await billingStore.upsert(orgId, {
      billingStatus: "incomplete",
      planId: plan.planId,
      orgDisplayName: pending.orgDisplayName,
      billingEmail: pending.email,
      seatLimit: plan.seatLimit,
      smsIncludedMonthly: plan.smsIncludedMonthly,
      stripeCustomerId: stripeCustomerId || pending.stripeCustomerId || "",
      stripeSubscriptionId,
      pendingCheckoutSessionId: checkoutSessionId
    });
    if (!created.ok) {
      return { ok: false, status: created.status || 503, error: created.error || "Unable to create workspace" };
    }
    const access = await billingStore.issueSignupAccessCode(orgId);
    if (!access.ok) {
      await billingStore.deleteAbandonedIncompleteOrg(orgId);
      return { ok: false, status: access.status || 503, error: access.error || "Unable to issue access code" };
    }
    await billingStore.upsert(orgId, {
      pendingAccessCodeDelivery: access.accessCode,
      billingStatus,
      signupAccessCodeIssuedAt: toIso(now())
    });
    const delivery = await emailSignupAccessCode({
      email: pending.email,
      accessCode: access.accessCode,
      orgId
    });
    if (delivery?.ok) {
      await billingStore.upsert(orgId, { pendingAccessCodeDelivery: "" });
    }
    await billingStore.finishPendingSignup(pending.pendingSignupId);
    return {
      ok: true,
      status: 200,
      alreadyIssued: false,
      orgId,
      accessCode: access.accessCode,
      emailed: Boolean(delivery?.ok),
      emailMasked: maskEmail(pending.email),
      inviteLink: "",
      billingStatus
    };
  }

  async function handleBillingSignupClaim(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }
    const checkoutSessionId = sanitize(payload?.checkoutSessionId || payload?.sessionId, 256) || "";
    if (!checkoutSessionId) {
      writeJson(response, 422, { error: "Claim requires checkoutSessionId", code: "claim_required" });
      return;
    }
    await billingStore.warm?.();
    const pending = billingStore.findPendingByCheckoutSessionId(checkoutSessionId);
    const paid = await checkoutSessionIsPaid({
      checkoutSessionId,
      pendingSignupId: pending?.pendingSignupId || "",
      stripeSecretKey,
      stripeApiBaseUrl,
      fetchImpl,
      nodeEnv: env?.NODE_ENV
    });
    if (!paid.ok) {
      writeJson(response, paid.status || 402, { error: paid.error, code: paid.code || "checkout_unpaid" });
      return;
    }
    const fulfilled = await fulfillPaidSignup({
      checkoutSessionId,
      pending,
      stripeCustomerId: paid.customerId || pending?.stripeCustomerId || "",
      stripeSubscriptionId: paid.subscriptionId || "",
      billingStatus: checkoutCompletionBillingStatus({ metadata: { trialDays: paid.trialDays } })
    });
    if (!fulfilled.ok) {
      writeJson(response, fulfilled.status || 404, { error: fulfilled.error, code: fulfilled.code });
      return;
    }
    const inviteLink = buildJoinLink(request);
    writeJson(response, 200, {
      orgId: fulfilled.orgId,
      accessCode: fulfilled.accessCode || undefined,
      alreadyIssued: Boolean(fulfilled.alreadyIssued),
      emailed: Boolean(fulfilled.emailed),
      emailMasked: fulfilled.emailMasked || "",
      inviteLink,
      billingStatus: fulfilled.billingStatus || "active",
      note: fulfilled.accessCode
        ? "Checkout confirmed. Save this access code. A copy was emailed when delivery is configured."
        : "Checkout confirmed. The access code was emailed. It is not included in the page address."
    });
  }

  function handlePublicPricing(request, response) {
    if (request.method !== "GET") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }
    writeJson(response, 200, publicPricingPayload());
  }

  async function handleBillingWebhook(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    let rawBody;
    try {
      rawBody = typeof readRawBody === "function"
        ? await readRawBody(request)
        : Buffer.from("");
    } catch (error) {
      writeJson(response, 400, { error: error.message || "Invalid webhook body" });
      return;
    }

    const signatureHeader = sanitize(
      request.headers?.["stripe-signature"] || request.headers?.["Stripe-Signature"],
      1024
    );

    const secret = String(stripeWebhookSecret || "").trim();
    if (secret) {
      const verified = verifyStripeWebhookSignature({
        rawBody,
        signatureHeader,
        secret,
        now
      });
      if (!verified.ok) {
        writeJson(response, 400, { error: verified.error || "Invalid Stripe signature" });
        return;
      }
    } else if (String(process.env.NODE_ENV || "").toLowerCase() === "production") {
      writeJson(response, 503, { error: "Stripe webhook secret is not configured" });
      return;
    }

    let event;
    try {
      event = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || ""));
    } catch {
      writeJson(response, 400, { error: "Webhook body must be valid JSON" });
      return;
    }

    const eventId = sanitize(event?.id, 256) || "";
    const eventType = sanitize(event?.type, 128) || "";
    if (!eventId || !eventType) {
      writeJson(response, 422, { error: "Webhook event id and type are required" });
      return;
    }

    if (await billingStore.hasProcessedWebhookEvent(eventId)) {
      writeJson(response, 200, { received: true, duplicate: true });
      return;
    }

    try {
      const result = await applyStripeBillingEvent(event, {
        billingStore,
        now,
        env,
        onPaidCheckout: async (session) => {
          await billingStore.warm?.();
          const pendingId = sanitize(session?.metadata?.pendingSignupId, 128) || "";
          if (!pendingId) {
            return { handled: false, orgId: "" };
          }
          const sessionId = sanitize(session?.id, 256) || "";
          const pending = billingStore.findPendingByCheckoutSessionId(sessionId);
          if (!pending) {
            return { handled: true, skipped: true, orgId: "" };
          }
          const fulfilled = await fulfillPaidSignup({
            checkoutSessionId: sessionId,
            pending,
            stripeCustomerId: sanitize(session?.customer, 256) || "",
            stripeSubscriptionId: sanitize(session?.subscription, 256) || "",
            billingStatus: checkoutCompletionBillingStatus(session)
          });
          return {
            handled: Boolean(fulfilled.ok),
            orgId: fulfilled.orgId || "",
            accessCode: fulfilled.accessCode || ""
          };
        },
        onCheckoutReleased: async (session) => {
          await billingStore.warm?.();
          const sessionId = sanitize(session?.id, 256) || "";
          await billingStore.releasePendingCheckout(sessionId);
          return { handled: true, released: true, orgId: "" };
        }
      });

      if (result.orgId) {
        await billingStore.markWebhookEventProcessed(result.orgId, eventId);
      }

      writeJson(response, 200, {
        received: true,
        handled: Boolean(result.handled),
        pendingPayment: Boolean(result.pendingPayment),
        orgId: result.orgId || ""
      });
    } catch (error) {
      writeJson(response, 500, {
        error: sanitize(error?.message, 512) || "Webhook handler failed"
      });
    }
  }

  /**
   * Called after a successful SMS delivery. Increments usage and reports
   * Stripe metered overage units when usage exceeds the included allotment.
   */
  async function recordSuccessfulSmsSend(orgId, { provider = "", quantity = 1 } = {}) {
    const key = sanitize(orgId, 128) || "";
    if (!key) {
      return { ok: false, skipped: true, reason: "missing_org" };
    }

    // Count real Twilio and simulated (local) sends so allotment math works in tests.
    if (provider && provider !== "twilio" && provider !== "simulated") {
      return { ok: true, skipped: true, reason: "non_sms_provider" };
    }

    const incremented = await billingStore.incrementSmsUsage(key, { count: quantity });
    if (!incremented.ok) {
      return incremented;
    }

    const entitlement = evaluateEntitlement(incremented.billing, { now });
    if (entitlement.smsOverageUnits <= 0) {
      return {
        ok: true,
        billing: incremented.billing,
        overageReported: false,
        smsUsedPeriod: entitlement.smsUsedPeriod
      };
    }

    // Report only the units that crossed the allotment on this increment.
    const previousUsed = entitlement.smsUsedPeriod - Math.max(1, quantity);
    const previousOverage = Math.max(0, previousUsed - entitlement.smsIncludedMonthly);
    const newlyOverage = entitlement.smsOverageUnits - previousOverage;
    if (newlyOverage <= 0) {
      return {
        ok: true,
        billing: incremented.billing,
        overageReported: false,
        smsUsedPeriod: entitlement.smsUsedPeriod
      };
    }

    try {
      const report = await reportSmsOverage({
        billing: incremented.billing,
        quantity: newlyOverage,
        stripeSecretKey,
        stripeApiBaseUrl,
        smsMeteredPriceId: resolveSmsMeteredPriceId(env),
        fetchImpl,
        now
      });
      return {
        ok: true,
        billing: incremented.billing,
        overageReported: Boolean(report?.reported),
        report,
        smsUsedPeriod: entitlement.smsUsedPeriod
      };
    } catch (error) {
      return {
        ok: true,
        billing: incremented.billing,
        overageReported: false,
        error: sanitize(error?.message, 512) || "overage_report_failed",
        smsUsedPeriod: entitlement.smsUsedPeriod
      };
    }
  }

  return {
    parseBillingRoute,
    handleBillingRequest,
    assertOrgEntitled,
    assertOrgOwner,
    recordSuccessfulSmsSend,
    evaluateEntitlementForOrg: async (orgId) => {
      const existing = await billingStore.getByOrgId(orgId);
      return {
        ok: true,
        billing: existing.billing,
        entitlement: evaluateEntitlement(existing.billing, { now })
      };
    }
  };
}

export function toPublicBillingSummary(billing, entitlement) {
  const record = billing || {};
  const gate = entitlement || evaluateEntitlement(record);
  if (gate.billingStatus === "missing") {
    return {
      orgId: record.orgId || "",
      billingStatus: "missing",
      planId: "",
      planDisplayName: "No plan",
      seatLimit: 0,
      seatUsed: 0,
      smsIncludedMonthly: 0,
      smsUsedPeriod: 0,
      smsOverageUnits: 0,
      overagePerSmsCents: SMS_OVERAGE_UNIT_AMOUNT_CENTS,
      periodStart: "",
      periodEnd: "",
      entitled: false,
      graceActive: false,
      graceEndsAt: "",
      hasStripeCustomer: false,
      hasSubscription: false,
      orgDisplayName: record.orgDisplayName || "",
      billingEmail: record.billingEmail || "",
      updatedAt: record.updatedAt || ""
    };
  }
  const plan = resolvePlanCatalogEntry(record.planId);
  // Existing orgs often persist `members: []` before Team hydration. An empty
  // array is truthy for Array.isArray, so fall back to the signup-owner seat
  // the same way GET /api/members does until the roster is written.
  const rawMembers = Array.isArray(record.members) ? record.members : [];
  const occupiedSeats = rawMembers.length > 0
    ? countOccupiedSeats(rawMembers)
    : (record.accessCodeHash || record.signupUserId ? 1 : 0);
  return {
    orgId: record.orgId || "",
    billingStatus: gate.billingStatus,
    planId: plan.planId,
    planDisplayName: plan.displayName,
    seatLimit: gate.seatLimit,
    seatUsed: occupiedSeats,
    smsIncludedMonthly: gate.smsIncludedMonthly,
    smsUsedPeriod: gate.smsUsedPeriod,
    smsOverageUnits: gate.smsOverageUnits,
    overagePerSmsCents: SMS_OVERAGE_UNIT_AMOUNT_CENTS,
    voiceEstimatesUnlimited: gate.voiceEstimatesUnlimited === true,
    voiceEstimatesIncludedMonthly: gate.voiceEstimatesIncludedMonthly,
    voiceEstimatesUsedPeriod: gate.voiceEstimatesUsedPeriod,
    voiceEstimatesRemaining: gate.voiceEstimatesRemaining,
    voiceEstimatePeriodStart: gate.voiceEstimatePeriodStart || "",
    periodStart: record.periodStart || "",
    periodEnd: record.periodEnd || "",
    entitled: gate.entitled,
    graceActive: gate.graceActive,
    graceEndsAt: gate.graceEndsAt || "",
    hasStripeCustomer: Boolean(record.stripeCustomerId),
    hasSubscription: Boolean(record.stripeSubscriptionId),
    orgDisplayName: record.orgDisplayName || "",
    billingEmail: record.billingEmail || "",
    updatedAt: record.updatedAt || ""
  };
}

export async function createSaasCheckoutSession({
  orgId,
  planId,
  interval = "month",
  priceId,
  customerId = "",
  billingEmail = "",
  origin,
  stripeSecretKey = "",
  stripeApiBaseUrl = "https://api.stripe.com/v1",
  successUrl = "",
  cancelUrl = "",
  smsMeteredPriceId = "",
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  automaticTax = true,
  trialPeriodDays = 0,
  signupPendingId = ""
} = {}) {
  const key = String(stripeSecretKey || "").trim();
  if (!key) {
    return createSimulatedSaasCheckoutSession({
      orgId,
      planId,
      interval,
      origin,
      now,
      signupPendingId
    });
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch is unavailable for Stripe billing checkout");
  }

  const resolvedSuccessUrl = String(successUrl || "").trim()
    || `${String(origin || "http://localhost").replace(/\/$/, "")}/billing/success?orgId=${encodeURIComponent(orgId)}`;
  const resolvedCancelUrl = String(cancelUrl || "").trim()
    || `${String(origin || "http://localhost").replace(/\/$/, "")}/billing/cancel?orgId=${encodeURIComponent(orgId)}`;

  const body = new URLSearchParams();
  body.set("mode", "subscription");
  body.set("success_url", resolvedSuccessUrl);
  body.set("cancel_url", resolvedCancelUrl);
  body.set("client_reference_id", String(signupPendingId || orgId || ""));
  if (orgId) {
    body.set("metadata[orgId]", String(orgId));
  }
  if (signupPendingId) {
    body.set("metadata[pendingSignupId]", String(signupPendingId));
  }
  body.set("metadata[purpose]", SAAS_PURPOSE);
  body.set("metadata[planId]", String(planId || ""));
  body.set("metadata[interval]", String(interval || "month"));
  body.set("subscription_data[metadata][orgId]", String(orgId || ""));
  body.set("subscription_data[metadata][purpose]", SAAS_PURPOSE);
  body.set("subscription_data[metadata][planId]", String(planId || ""));
  body.set("line_items[0][price]", String(priceId || ""));
  body.set("line_items[0][quantity]", "1");

  const trialDays = Math.max(0, Math.floor(Number(trialPeriodDays) || 0));
  if (trialDays > 0) {
    body.set("subscription_data[trial_period_days]", String(trialDays));
    body.set("metadata[trialDays]", String(trialDays));
    body.set("subscription_data[metadata][trialDays]", String(trialDays));
  }

  if (smsMeteredPriceId) {
    body.set("line_items[1][price]", String(smsMeteredPriceId));
  }

  if (automaticTax) {
    body.set("automatic_tax[enabled]", "true");
  }

  if (customerId) {
    body.set("customer", String(customerId));
  } else if (billingEmail) {
    body.set("customer_email", String(billingEmail));
  }

  const response = await fetchImpl(`${String(stripeApiBaseUrl).replace(/\/$/, "")}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": `saas_${orgId}_${planId}_${interval}`.slice(0, 64)
    },
    body
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      sanitizeString(payload?.error?.message, 512) || `Stripe SaaS checkout failed (${response.status})`
    );
  }

  const checkoutUrl = sanitizeString(payload?.url, 2_000);
  const sessionId = sanitizeString(payload?.id, 256);
  if (!checkoutUrl || !sessionId) {
    throw new Error("Stripe SaaS checkout response missing session url");
  }

  return {
    provider: "stripe",
    mode: "subscription",
    purpose: SAAS_PURPOSE,
    sessionId,
    checkoutUrl
  };
}

export async function createBillingPortalSession({
  orgId,
  customerId,
  origin,
  stripeSecretKey = "",
  stripeApiBaseUrl = "https://api.stripe.com/v1",
  returnUrl = "",
  fetchImpl = globalThis.fetch,
  now = () => new Date()
} = {}) {
  const key = String(stripeSecretKey || "").trim();
  if (!key) {
    const base = String(origin || "http://localhost").replace(/\/$/, "");
    return {
      provider: "simulated",
      portalUrl: `${base}/simulated-billing-portal?orgId=${encodeURIComponent(orgId || "")}&t=${now().getTime()}`
    };
  }

  if (!customerId) {
    throw new Error("A Stripe customer is required before opening the billing portal");
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch is unavailable for Stripe billing portal");
  }

  const resolvedReturnUrl = String(returnUrl || "").trim()
    || `${String(origin || "http://localhost").replace(/\/$/, "")}/billing/manage`;

  const body = new URLSearchParams();
  body.set("customer", String(customerId));
  body.set("return_url", resolvedReturnUrl);

  const response = await fetchImpl(
    `${String(stripeApiBaseUrl).replace(/\/$/, "")}/billing_portal/sessions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      sanitizeString(payload?.error?.message, 512) || `Stripe portal failed (${response.status})`
    );
  }

  const portalUrl = sanitizeString(payload?.url, 2_000);
  if (!portalUrl) {
    throw new Error("Stripe portal response missing url");
  }

  return {
    provider: "stripe",
    portalUrl
  };
}

export async function reportSmsOverageUsage({
  billing,
  quantity = 1,
  stripeSecretKey = "",
  stripeApiBaseUrl = "https://api.stripe.com/v1",
  smsMeteredPriceId = "",
  fetchImpl = globalThis.fetch,
  now = () => new Date()
} = {}) {
  const key = String(stripeSecretKey || "").trim();
  const units = Math.max(0, Number(quantity) || 0);
  if (!units) {
    return { reported: false, reason: "no_units" };
  }

  if (!key) {
    return {
      reported: true,
      provider: "simulated",
      quantity: units,
      unitAmountCents: SMS_OVERAGE_UNIT_AMOUNT_CENTS
    };
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch is unavailable for SMS overage reporting");
  }

  const subscriptionItemId = sanitizeString(billing?.stripeSmsSubscriptionItemId, 256);
  if (subscriptionItemId) {
    const body = new URLSearchParams();
    body.set("quantity", String(units));
    body.set("timestamp", String(Math.floor(now().getTime() / 1000)));
    body.set("action", "increment");

    const response = await fetchImpl(
      `${String(stripeApiBaseUrl).replace(/\/$/, "")}/subscription_items/${encodeURIComponent(subscriptionItemId)}/usage_records`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body
      }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        sanitizeString(payload?.error?.message, 512) || `Stripe usage record failed (${response.status})`
      );
    }
    return {
      reported: true,
      provider: "stripe",
      mode: "metered_usage_record",
      quantity: units,
      usageRecordId: sanitizeString(payload?.id, 256)
    };
  }

  const customerId = sanitizeString(billing?.stripeCustomerId, 256);
  if (!customerId) {
    return { reported: false, reason: "missing_customer" };
  }

  // Fallback: invoice item at $0.02 when metered subscription item is not attached yet.
  const body = new URLSearchParams();
  body.set("customer", customerId);
  body.set("amount", String(units * SMS_OVERAGE_UNIT_AMOUNT_CENTS));
  body.set("currency", "usd");
  body.set("description", `Tradeflow SMS overage (${units} messages @ $0.02)`);
  body.set("metadata[purpose]", "saas_sms_overage");
  body.set("metadata[orgId]", sanitizeString(billing?.orgId, 128) || "");
  if (smsMeteredPriceId) {
    body.set("metadata[priceId]", smsMeteredPriceId);
  }

  const response = await fetchImpl(
    `${String(stripeApiBaseUrl).replace(/\/$/, "")}/invoiceitems`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      sanitizeString(payload?.error?.message, 512) || `Stripe invoice item failed (${response.status})`
    );
  }

  return {
    reported: true,
    provider: "stripe",
    mode: "invoice_item",
    quantity: units,
    invoiceItemId: sanitizeString(payload?.id, 256)
  };
}

export function verifyStripeWebhookSignature({
  rawBody,
  signatureHeader,
  secret,
  now = () => new Date(),
  toleranceSeconds = 300
} = {}) {
  const header = String(signatureHeader || "");
  const parts = Object.fromEntries(
    header.split(",").map((piece) => {
      const [k, ...rest] = piece.trim().split("=");
      return [k, rest.join("=")];
    }).filter(([k, v]) => k && v)
  );

  const timestamp = Number(parts.t);
  const signatures = [parts.v1, parts.v0].filter(Boolean);
  if (!Number.isFinite(timestamp) || signatures.length === 0) {
    return { ok: false, error: "Malformed Stripe-Signature header" };
  }

  const ageSeconds = Math.abs(Math.floor(now().getTime() / 1000) - timestamp);
  if (ageSeconds > toleranceSeconds) {
    return { ok: false, error: "Stripe webhook timestamp outside tolerance" };
  }

  const payload = `${timestamp}.${Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "")}`;
  const expected = createHmac("sha256", secret).update(payload, "utf8").digest("hex");

  for (const candidate of signatures) {
    const left = Buffer.from(expected, "utf8");
    const right = Buffer.from(String(candidate), "utf8");
    if (left.length === right.length && timingSafeEqual(left, right)) {
      return { ok: true };
    }
  }

  return { ok: false, error: "Stripe webhook signature mismatch" };
}

export async function applyStripeBillingEvent(event, {
  billingStore,
  now = () => new Date(),
  env = process.env,
  onPaidCheckout = null,
  onCheckoutReleased = null
} = {}) {
  const type = sanitizeString(event?.type, 128) || "";
  const object = event?.data?.object && typeof event.data.object === "object"
    ? event.data.object
    : {};

  if (type.startsWith("customer.subscription.")) {
    return applySubscriptionEvent(type, object, { billingStore, now, env });
  }

  if (type === "invoice.paid" || type === "invoice.payment_failed") {
    return applyInvoiceEvent(type, object, { billingStore, now });
  }

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    return applyCheckoutCompletedEvent(object, { billingStore, now, env, onPaidCheckout });
  }

  if (type === "checkout.session.async_payment_failed" || type === "checkout.session.expired") {
    if (typeof onCheckoutReleased === "function") {
      return onCheckoutReleased(object);
    }
    return { handled: true, released: true, orgId: "" };
  }

  return { handled: false, orgId: "" };
}

async function applySubscriptionEvent(type, subscription, { billingStore, now, env }) {
  const orgId = await resolveOrgIdFromStripeObject(subscription, billingStore);
  if (!orgId) {
    return { handled: false, orgId: "" };
  }

  const status = mapStripeSubscriptionStatus(subscription.status);
  const planId = resolvePlanIdFromSubscription(subscription, env);
  const plan = resolvePlanCatalogEntry(planId);
  const periodStart = unixToIso(subscription.current_period_start);
  const periodEnd = unixToIso(subscription.current_period_end);
  const smsItemId = findSmsSubscriptionItemId(subscription, env);

  const patch = {
    billingStatus: status,
    planId: plan.planId,
    stripeSubscriptionId: sanitizeString(subscription.id, 256) || "",
    stripeCustomerId: sanitizeString(subscription.customer, 256) || "",
    seatLimit: plan.seatLimit,
    smsIncludedMonthly: plan.smsIncludedMonthly,
    periodStart,
    periodEnd,
    ...(smsItemId ? { stripeSmsSubscriptionItemId: smsItemId } : {}),
    ...(status === "past_due"
      ? { pastDueSince: toIso(now()) }
      : status === "active" || status === "trialing"
        ? { pastDueSince: "" }
        : {})
  };

  if (type === "customer.subscription.deleted") {
    patch.billingStatus = "canceled";
    patch.stripeSubscriptionId = sanitizeString(subscription.id, 256) || "";
  }

  // Reset SMS counters when a new billing period starts
  const existing = await billingStore.getByOrgId(orgId);
  if (existing.billing && periodStart && existing.billing.periodStart !== periodStart) {
    patch.smsUsedPeriod = 0;
  }

  await billingStore.upsert(orgId, patch);
  return { handled: true, orgId };
}

async function applyInvoiceEvent(type, invoice, { billingStore, now }) {
  const orgId = await resolveOrgIdFromStripeObject(invoice, billingStore);
  if (!orgId) {
    return { handled: false, orgId: "" };
  }

  if (type === "invoice.paid") {
    await billingStore.upsert(orgId, {
      billingStatus: "active",
      pastDueSince: "",
      stripeCustomerId: sanitizeString(invoice.customer, 256) || undefined,
      stripeSubscriptionId: sanitizeString(invoice.subscription, 256) || undefined
    });
    return { handled: true, orgId };
  }

  await billingStore.upsert(orgId, {
    billingStatus: "past_due",
    pastDueSince: toIso(now()),
    stripeCustomerId: sanitizeString(invoice.customer, 256) || undefined,
    stripeSubscriptionId: sanitizeString(invoice.subscription, 256) || undefined
  });
  return { handled: true, orgId };
}

async function applyCheckoutCompletedEvent(session, { billingStore, onPaidCheckout }) {
  const purpose = sanitizeString(session?.metadata?.purpose, 64);
  if (purpose && purpose !== SAAS_PURPOSE) {
    // Deposit (or other) Checkout — ignore for SaaS billing.
    return { handled: false, orgId: "" };
  }

  if (stripeCheckoutPaymentState(session) !== "paid") {
    return { handled: true, pendingPayment: true, orgId: "" };
  }

  if (typeof onPaidCheckout === "function") {
    const fulfilled = await onPaidCheckout(session);
    if (fulfilled?.handled) {
      return fulfilled;
    }
  }

  const orgId = sanitizeString(session?.metadata?.orgId, 128) || "";
  if (!orgId) {
    return { handled: false, orgId: "" };
  }
  const existing = await billingStore.getByOrgId(orgId);
  if (!existing.billing) {
    return { handled: false, orgId: "" };
  }

  const requestedPlanId = sanitizeString(session?.metadata?.planId, 32)?.toLowerCase() || "pro";
  const plan = resolvePlanCatalogEntry(requestedPlanId === "free" ? "pro" : requestedPlanId);
  const billingStatus = checkoutCompletionBillingStatus(session);

  await billingStore.upsert(orgId, {
    billingStatus,
    planId: plan.planId,
    seatLimit: plan.seatLimit,
    smsIncludedMonthly: plan.smsIncludedMonthly,
    stripeCustomerId: sanitizeString(session.customer, 256) || existing.billing.stripeCustomerId || "",
    stripeSubscriptionId: sanitizeString(session.subscription, 256) || existing.billing.stripeSubscriptionId || "",
    pastDueSince: ""
  });

  return { handled: true, orgId };
}

async function resolveOrgIdFromStripeObject(object, billingStore) {
  const fromMeta = sanitizeString(object?.metadata?.orgId, 128);
  if (fromMeta) {
    return fromMeta;
  }

  const subscriptionId = sanitizeString(object?.subscription || object?.id, 256);
  if (subscriptionId && String(object?.object || "") === "subscription") {
    const bySub = await billingStore.findByStripeSubscriptionId(subscriptionId);
    if (bySub.billing) {
      return bySub.billing.orgId;
    }
  }

  if (object?.subscription) {
    const bySub = await billingStore.findByStripeSubscriptionId(object.subscription);
    if (bySub.billing) {
      return bySub.billing.orgId;
    }
  }

  const customerId = sanitizeString(object?.customer, 256);
  if (customerId) {
    const byCustomer = await billingStore.findByStripeCustomerId(customerId);
    if (byCustomer.billing) {
      return byCustomer.billing.orgId;
    }
  }

  return "";
}

function mapStripeSubscriptionStatus(status) {
  switch (String(status || "").toLowerCase()) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "past_due":
      return "past_due";
    case "unpaid":
      return "unpaid";
    case "canceled":
    case "cancelled":
      return "canceled";
    case "incomplete":
    case "incomplete_expired":
      return "incomplete";
    default:
      return "incomplete";
  }
}

function resolvePlanIdFromSubscription(subscription, env) {
  const fromMeta = sanitizeString(subscription?.metadata?.planId, 32)?.toLowerCase();
  if (isPurchasablePlanId(fromMeta)) {
    return "pro";
  }

  const priceIds = [];
  const items = Array.isArray(subscription?.items?.data) ? subscription.items.data : [];
  for (const item of items) {
    const priceId = sanitizeString(item?.price?.id || item?.plan?.id, 256);
    if (priceId) {
      priceIds.push(priceId);
    }
  }

  const proMonthly = resolveStripePriceId("pro", "month", env);
  const proAnnual = resolveStripePriceId("pro", "year", env);
  const knownPaidPrices = new Set(
    [proMonthly, proAnnual, ...legacyStarterStripePriceIds(env)].filter(Boolean)
  );

  if (priceIds.some((id) => knownPaidPrices.has(id))) {
    return "pro";
  }

  // A Stripe subscription with no recognizable price is still a paid plan.
  // Defaulting to Free would apply the voice-estimate cap to a paying shop.
  return "pro";
}

function findSmsSubscriptionItemId(subscription, env) {
  const meteredPriceId = resolveSmsMeteredPriceId(env);
  if (!meteredPriceId) {
    return "";
  }
  const items = Array.isArray(subscription?.items?.data) ? subscription.items.data : [];
  for (const item of items) {
    const priceId = sanitizeString(item?.price?.id, 256);
    if (priceId === meteredPriceId) {
      return sanitizeString(item?.id, 256) || "";
    }
  }
  return "";
}

async function createStripeCustomer({
  orgId,
  email,
  name,
  stripeSecretKey,
  stripeApiBaseUrl,
  fetchImpl
}) {
  const body = new URLSearchParams();
  if (email) {
    body.set("email", email);
  }
  if (name) {
    body.set("name", name);
  }
  body.set("metadata[orgId]", String(orgId || ""));
  body.set("metadata[purpose]", SAAS_PURPOSE);

  const response = await fetchImpl(`${String(stripeApiBaseUrl).replace(/\/$/, "")}/customers`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      sanitizeString(payload?.error?.message, 512) || `Stripe customer create failed (${response.status})`
    );
  }
  const customerId = sanitizeString(payload?.id, 256);
  if (!customerId) {
    throw new Error("Stripe customer response missing id");
  }
  return customerId;
}

export async function checkoutSessionIsPaid({
  checkoutSessionId,
  orgId = "",
  pendingSignupId = "",
  stripeSecretKey = "",
  stripeApiBaseUrl = "https://api.stripe.com/v1",
  fetchImpl = globalThis.fetch,
  nodeEnv = ""
} = {}) {
  const key = String(stripeSecretKey || "").trim();
  if (!key) {
    if (String(nodeEnv || "").trim().toLowerCase() === "production") {
      return {
        ok: false,
        status: 503,
        code: "checkout_unconfigured",
        error: "Stripe is not configured, so paid signup cannot issue an access code."
      };
    }
    if (String(checkoutSessionId || "").startsWith("sim_saas_")) {
      return { ok: true, provider: "simulated" };
    }
    return { ok: false, status: 402, code: "checkout_unpaid", error: "Checkout has not completed." };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, status: 503, code: "checkout_unconfigured", error: "Stripe lookup is unavailable." };
  }
  const response = await fetchImpl(
    `${String(stripeApiBaseUrl).replace(/\/$/, "")}/checkout/sessions/${encodeURIComponent(checkoutSessionId)}`,
    { headers: { Authorization: `Bearer ${key}` } }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    return {
      ok: false,
      status: 402,
      code: "checkout_unpaid",
      error: sanitizeString(payload?.error?.message, 512) || "Checkout has not completed."
    };
  }
  const state = stripeCheckoutPaymentState(payload);
  const metadataPending = sanitizeString(payload?.metadata?.pendingSignupId, 128) || "";
  const metadataOrg = sanitizeString(payload?.metadata?.orgId, 128) || "";
  if (state !== "paid") {
    const processing = String(payload?.status || "").toLowerCase() === "complete";
    return {
      ok: false,
      status: 402,
      code: processing ? "payment_pending" : "checkout_unpaid",
      error: processing
        ? "Payment is processing. The access code is emailed when the payment clears."
        : "Checkout has not been paid."
    };
  }
  if (pendingSignupId && metadataPending && metadataPending !== pendingSignupId) {
    return { ok: false, status: 404, code: "claim_not_found", error: "Checkout session does not match this signup." };
  }
  if (orgId && metadataOrg && metadataOrg !== orgId) {
    return { ok: false, status: 404, code: "claim_not_found", error: "Checkout session does not match this workspace." };
  }
  return {
    ok: true,
    provider: "stripe",
    customerId: sanitizeString(payload?.customer, 256) || "",
    subscriptionId: sanitizeString(payload?.subscription, 256) || "",
    trialDays: Number.parseInt(String(payload?.metadata?.trialDays || ""), 10) || 0
  };
}

function checkoutCompletionBillingStatus(session) {
  const trialDays = Number.parseInt(String(session?.metadata?.trialDays || ""), 10);
  if (Number.isFinite(trialDays) && trialDays > 0) {
    return "trialing";
  }
  return "active";
}

export function stripeCheckoutPaymentState(session) {
  const paymentStatus = String(session?.payment_status || "").toLowerCase();
  if (paymentStatus === "paid" || paymentStatus === "no_payment_required") {
    return "paid";
  }
  return "unpaid";
}

function createSimulatedSaasCheckoutSession({ orgId, planId, interval, origin, now, signupPendingId = "" }) {
  const sessionId = `sim_saas_${sanitizeString(signupPendingId || orgId, 64) || "org"}_${now().getTime()}`;
  const base = String(origin || "http://localhost").replace(/\/$/, "");
  return {
    provider: "simulated",
    mode: "subscription",
    purpose: SAAS_PURPOSE,
    sessionId,
    checkoutUrl: `${base}/simulated-billing-checkout?session=${encodeURIComponent(sessionId)}&plan=${encodeURIComponent(planId || "")}&interval=${encodeURIComponent(interval || "month")}`
  };
}

function buildSignupOrgId(orgDisplayName) {
  const slug = String(orgDisplayName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "shop";
  return `org_${slug}_${randomBytes(4).toString("hex")}`;
}

function shouldReturnSignupDevCode(env = process.env) {
  const flag = String(env?.TRADEFLOW_SIGNUP_RETURN_DEV_CODE || "").trim().toLowerCase();
  if (flag === "1" || flag === "true" || flag === "yes") {
    return true;
  }
  return String(env?.NODE_ENV || "").trim().toLowerCase() === "test";
}

/**
 * Caddy reverse_proxy appends the real client to X-Forwarded-For. Rate limits
 * use that last hop. A single value is both the first and the last hop.
 */
export function resolveSignupClientKey(request, requestContext = null, sanitize = sanitizeString) {
  const fromContext = sanitize(requestContext?.clientKey, 128) || "";
  if (fromContext) {
    return fromContext;
  }

  const forwarded = sanitize(request?.headers?.["x-forwarded-for"], 512) || "";
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((hop) => sanitize(hop, 128) || "")
      .filter(Boolean);
    if (hops.length > 0) {
      return hops[hops.length - 1];
    }
  }

  return sanitize(request?.socket?.remoteAddress, 128) || "";
}

/**
 * Operator/admin gate for pilot onboarding. Uses a dedicated env secret so
 * Nicholas can mint free-pilot orgs without expanding TRADEFLOW_AUTH_TOKENS
 * or going through Stripe signup.
 */
export function assertOnboardingAdmin(request, configuredToken) {
  const expected = String(configuredToken || "").trim();
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: "Operator onboarding is not configured (set TRADEFLOW_ONBOARDING_ADMIN_TOKEN)"
    };
  }

  const authorization = request?.headers?.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return {
      ok: false,
      status: 401,
      error: "Missing operator bearer token"
    };
  }

  const provided = authorization.slice("Bearer ".length).trim();
  if (!provided || !timingSafeEqualStrings(provided, expected)) {
    return {
      ok: false,
      status: 401,
      error: "Invalid operator token"
    };
  }

  return { ok: true };
}

function timingSafeEqualStrings(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  if (left.length !== right.length) {
    return false;
  }
  try {
    return timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

function unixToIso(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "";
  }
  return new Date(seconds * 1000).toISOString();
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}
