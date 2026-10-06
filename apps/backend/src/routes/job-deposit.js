import { createHash } from "node:crypto";
import { decodeRouteParam } from "../utils/route-params.js";

const DEPOSIT_STATUSES = new Set(["none", "pending", "paid", "failed", "canceled"]);
const DEPOSIT_STATUS_TRANSITIONS = new Set([
  "pending->paid",
  "pending->failed",
  "pending->canceled"
]);
const APPROVED_DEPOSIT_STATUSES = new Set(["approved", "customer_signed_off"]);

export function createJobDepositRouteSupport({
  authenticate,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  getStore,
  sanitizeString,
  sanitizeMoney,
  roundMoney,
  resolveRequestOrigin,
  createCheckoutSession,
  verifyCheckoutSessionStatus = verifyStripeCheckoutSessionStatus,
  now = () => new Date(),
  tokenMap,
  sessionStore,
  assertOrgEntitled = null
} = {}) {
  function parseJobDepositRoute(pathname) {
    const match = /^\/api\/jobs\/([^/]+)\/deposit$/.exec(pathname);
    if (!match) {
      return null;
    }

    return {
      jobId: decodeRouteParam(match[1])
    };
  }

  function parseJobDepositStatusRoute(pathname) {
    const match = /^\/api\/jobs\/([^/]+)\/deposit\/status$/.exec(pathname);
    if (!match) {
      return null;
    }

    return {
      jobId: decodeRouteParam(match[1])
    };
  }

  async function handleJobDepositRequest(request, response, { jobId, requestContext } = {}) {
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

    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    if (typeof assertOrgEntitled === "function") {
      const entitlement = await assertOrgEntitled(request, { feature: "deposit" });
      if (!entitlement.ok) {
        writeJson(response, entitlement.status || 402, entitlement.body || { error: "Billing entitlement denied" });
        return;
      }
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const lookupResult = await getStore().findByOrgAndId(orgResolution.orgId, jobId);
    if (!lookupResult.job) {
      writeJson(response, 404, {
        error: "Job not found",
        persistence: lookupResult.persistence
      });
      return;
    }

    const job = lookupResult.job;
    if (!APPROVED_DEPOSIT_STATUSES.has(job.status)) {
      writeJson(response, 409, {
        error: `Job must be approved before deposit (current status: ${job.status})`,
        persistence: lookupResult.persistence
      });
      return;
    }

    const amount = resolveDepositAmount(payload, job, { sanitizeMoney, roundMoney });
    if (amount === null || amount <= 0) {
      writeJson(response, 422, {
        error: "Deposit amount must be a positive number"
      });
      return;
    }

    const currency = (sanitizeString(payload?.currency, 8) || "USD").toUpperCase();
    if (currency !== "USD") {
      writeJson(response, 422, {
        error: "Only USD deposits are supported in this slice"
      });
      return;
    }

    const timestamp = toIsoTimestamp(now());
    const origin = typeof resolveRequestOrigin === "function"
      ? resolveRequestOrigin(request)
      : "http://localhost";

    let checkout;
    try {
      checkout = await (typeof createCheckoutSession === "function"
        ? createCheckoutSession({
            job,
            orgId: orgResolution.orgId,
            amount,
            currency,
            origin,
            requestContext
          })
        : createSimulatedCheckoutSession({
            job,
            amount,
            currency,
            origin,
            now: () => new Date(timestamp)
          }));
    } catch (error) {
      writeJson(response, 502, {
        error: sanitizeString(error?.message, 512) || "Deposit checkout provider failed"
      });
      return;
    }

    const nextJob = {
      ...job,
      ...normalizeDepositMetadata({
        depositRequested: true,
        depositAmount: amount,
        depositCurrency: currency,
        depositStatus: "pending",
        depositProvider: checkout.provider,
        depositSessionId: checkout.sessionId,
        depositCheckoutUrl: checkout.checkoutUrl,
        depositRequestedAt: timestamp,
        depositUpdatedAt: timestamp
      })
    };

    const upsertResult = await getStore().upsert(orgResolution.orgId, nextJob);
    if (!upsertResult?.ok) {
      // The store returns a real status/error for validation rejections (422
      // invalid payload, 409 status-transition conflict) as well as genuine
      // persistence failures (503) — surface whichever one actually happened
      // instead of flattening every failure into a misleading 503.
      writeJson(response, upsertResult?.status || 503, {
        error: upsertResult?.error || "Failed to persist deposit metadata",
        persistence: upsertResult?.persistence
      });
      return;
    }

    writeJson(response, 200, {
      job: upsertResult.job || nextJob,
      deposit: {
        amount,
        currency,
        status: "pending",
        provider: checkout.provider,
        sessionId: checkout.sessionId,
        checkoutUrl: checkout.checkoutUrl
      },
      persistence: upsertResult.persistence
    });
  }

  async function handleJobDepositStatusRequest(request, response, { jobId } = {}) {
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

    const nextStatus = sanitizeString(payload?.status, 32) || "";
    if (!DEPOSIT_STATUSES.has(nextStatus) || nextStatus === "none" || nextStatus === "pending") {
      writeJson(response, 422, {
        error: "Deposit status update requires paid, failed, or canceled"
      });
      return;
    }

    const lookupResult = await getStore().findByOrgAndId(orgResolution.orgId, jobId);
    if (!lookupResult.job) {
      writeJson(response, 404, {
        error: "Job not found",
        persistence: lookupResult.persistence
      });
      return;
    }

    const job = lookupResult.job;
    const currentDeposit = normalizeDepositMetadata(job);
    if (currentDeposit.depositStatus !== "pending") {
      writeJson(response, 409, {
        error: `Deposit status can only move from pending (current: ${currentDeposit.depositStatus})`,
        persistence: lookupResult.persistence
      });
      return;
    }

    const transitionKey = `pending->${nextStatus}`;
    if (!DEPOSIT_STATUS_TRANSITIONS.has(transitionKey)) {
      writeJson(response, 422, {
        error: `Unsupported deposit status transition: ${transitionKey}`
      });
      return;
    }

    // Marking a deposit "paid" is the one transition with real fraud/
    // revenue-leakage exposure -- anyone with API access could otherwise
    // mark a deposit paid with no money ever moving. When the deposit was
    // opened against a real (non-simulated) Stripe checkout session, verify
    // the claimed outcome against Stripe's own record of that session
    // instead of trusting the request body. "failed"/"canceled" carry no
    // such exposure (they unlock nothing) and remain client-driven, matching
    // the existing behavior for those transitions.
    if (nextStatus === "paid" && currentDeposit.depositProvider === "stripe") {
      let verification;
      try {
        verification = await verifyCheckoutSessionStatus({
          sessionId: currentDeposit.depositSessionId
        });
      } catch (error) {
        writeJson(response, 502, {
          error: sanitizeString(error?.message, 512) || "Unable to verify deposit payment with Stripe"
        });
        return;
      }

      if (!verification?.paid) {
        writeJson(response, 409, {
          error: "Stripe reports this checkout session has not been paid; refusing to mark the deposit paid",
          persistence: lookupResult.persistence
        });
        return;
      }
    }

    const timestamp = toIsoTimestamp(now());
    const nextJob = {
      ...job,
      ...currentDeposit,
      depositStatus: nextStatus,
      depositUpdatedAt: timestamp
    };

    const upsertResult = await getStore().upsert(orgResolution.orgId, nextJob);
    if (!upsertResult?.ok) {
      writeJson(response, upsertResult?.status || 503, {
        error: upsertResult?.error || "Failed to persist deposit status",
        persistence: upsertResult?.persistence
      });
      return;
    }

    writeJson(response, 200, {
      job: upsertResult.job || nextJob,
      deposit: {
        amount: nextJob.depositAmount,
        currency: nextJob.depositCurrency,
        status: nextJob.depositStatus,
        provider: nextJob.depositProvider,
        sessionId: nextJob.depositSessionId,
        checkoutUrl: nextJob.depositCheckoutUrl
      },
      persistence: upsertResult.persistence
    });
  }

  return {
    parseJobDepositRoute,
    parseJobDepositStatusRoute,
    handleJobDepositRequest,
    handleJobDepositStatusRequest,
    normalizeDepositMetadata
  };
}

export function normalizeDepositMetadata(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const depositStatus = DEPOSIT_STATUSES.has(source.depositStatus)
    ? source.depositStatus
    : "none";
  const depositAmount = sanitizeMoneyValue(source.depositAmount);
  const depositCurrency = (sanitizeText(source.depositCurrency, 8) || "USD").toUpperCase() || "USD";

  return {
    depositRequested: Boolean(source.depositRequested) || depositStatus !== "none",
    depositAmount: depositAmount === null ? 0 : depositAmount,
    depositCurrency,
    depositStatus,
    depositProvider: sanitizeText(source.depositProvider, 64),
    depositSessionId: sanitizeText(source.depositSessionId, 256),
    depositCheckoutUrl: sanitizeText(source.depositCheckoutUrl, 2_000),
    depositRequestedAt: sanitizeText(source.depositRequestedAt, 64),
    depositUpdatedAt: sanitizeText(source.depositUpdatedAt, 64)
  };
}

function resolveDepositAmount(payload, job, { sanitizeMoney, roundMoney }) {
  if (payload && Object.prototype.hasOwnProperty.call(payload, "amount")) {
    return typeof sanitizeMoney === "function"
      ? sanitizeMoney(payload.amount)
      : sanitizeMoneyValue(payload.amount);
  }

  if (job?.depositAmount != null && Number(job.depositAmount) > 0) {
    return typeof sanitizeMoney === "function"
      ? sanitizeMoney(job.depositAmount)
      : sanitizeMoneyValue(job.depositAmount);
  }

  const lineItems = Array.isArray(job?.lineItems) ? job.lineItems : [];
  const total = lineItems.reduce((sum, item) => sum + Number(item?.total || 0), 0);
  if (!Number.isFinite(total) || total <= 0) {
    return null;
  }

  const suggested = Math.round(total * 0.3 * 100) / 100;
  return typeof roundMoney === "function" ? roundMoney(suggested) : suggested;
}

export async function createDepositCheckoutSession({
  job,
  orgId,
  amount,
  currency,
  origin,
  idempotencyKey = "",
  stripeSecretKey = process.env.TRADEFLOW_STRIPE_SECRET_KEY || "",
  stripeApiBaseUrl = process.env.TRADEFLOW_STRIPE_API_BASE_URL || "https://api.stripe.com/v1",
  successUrl = process.env.TRADEFLOW_DEPOSIT_SUCCESS_URL || "",
  cancelUrl = process.env.TRADEFLOW_DEPOSIT_CANCEL_URL || "",
  fetchImpl = globalThis.fetch,
  now = () => new Date()
} = {}) {
  const key = String(stripeSecretKey || "").trim();
  if (!key) {
    return createSimulatedCheckoutSession({
      job,
      amount,
      currency,
      origin,
      now
    });
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch is unavailable for Stripe checkout");
  }

  const resolvedSuccessUrl = String(successUrl || "").trim()
    || `${String(origin || "http://localhost").replace(/\/$/, "")}/deposit/success?jobId=${encodeURIComponent(job.id)}`;
  const resolvedCancelUrl = String(cancelUrl || "").trim()
    || `${String(origin || "http://localhost").replace(/\/$/, "")}/deposit/cancel?jobId=${encodeURIComponent(job.id)}`;

  const body = new URLSearchParams();
  body.set("mode", "payment");
  body.set("success_url", resolvedSuccessUrl);
  body.set("cancel_url", resolvedCancelUrl);
  body.set("client_reference_id", String(job.id || ""));
  body.set("metadata[jobId]", String(job.id || ""));
  body.set("metadata[orgId]", String(orgId || ""));
  body.set("metadata[purpose]", "deposit");
  body.set("line_items[0][quantity]", "1");
  body.set("line_items[0][price_data][currency]", String(currency || "usd").toLowerCase());
  body.set("line_items[0][price_data][unit_amount]", String(Math.round(Number(amount) * 100)));
  body.set(
    "line_items[0][price_data][product_data][name]",
    `Deposit for ${sanitizeText(job.customer?.name, 128) || "job"}`
  );

  // Stripe's Checkout Sessions API supports real, provider-side idempotency
  // (unlike Twilio's Messages API, which has none): a retried request with
  // the same key returns the original session instead of creating a
  // duplicate one. Without an explicit key from the caller, derive a stable
  // one from the job/amount/currency so an accidental double-submit (retry,
  // double-tap) for the same deposit request doesn't open two checkout
  // sessions.
  const resolvedIdempotencyKey = sanitizeText(idempotencyKey, 256)
    || buildDepositIdempotencyKey({ jobId: job?.id, amount, currency });

  const response = await fetchImpl(`${String(stripeApiBaseUrl).replace(/\/$/, "")}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": resolvedIdempotencyKey
    },
    body
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      sanitizeText(payload?.error?.message, 512) || `Stripe checkout failed (${response.status})`
    );
  }

  const checkoutUrl = sanitizeText(payload?.url, 2_000);
  const sessionId = sanitizeText(payload?.id, 256);
  if (!checkoutUrl || !sessionId) {
    throw new Error("Stripe checkout response missing session url");
  }

  return {
    provider: "stripe",
    sessionId,
    checkoutUrl
  };
}

export async function verifyStripeCheckoutSessionStatus({
  sessionId,
  stripeSecretKey = process.env.TRADEFLOW_STRIPE_SECRET_KEY || "",
  stripeApiBaseUrl = process.env.TRADEFLOW_STRIPE_API_BASE_URL || "https://api.stripe.com/v1",
  fetchImpl = globalThis.fetch
} = {}) {
  const key = String(stripeSecretKey || "").trim();
  const normalizedSessionId = sanitizeText(sessionId, 256);
  if (!key || !normalizedSessionId) {
    return { paid: false, status: "", paymentStatus: "" };
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch is unavailable for Stripe checkout verification");
  }

  const response = await fetchImpl(
    `${String(stripeApiBaseUrl).replace(/\/$/, "")}/checkout/sessions/${encodeURIComponent(normalizedSessionId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`
      }
    }
  );

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      sanitizeText(payload?.error?.message, 512) || `Stripe checkout session lookup failed (${response.status})`
    );
  }

  const status = sanitizeText(payload?.status, 32);
  const paymentStatus = sanitizeText(payload?.payment_status, 32);

  return {
    paid: status === "complete" && (paymentStatus === "paid" || paymentStatus === "no_payment_required"),
    status,
    paymentStatus
  };
}

function buildDepositIdempotencyKey({ jobId, amount, currency }) {
  return createHash("sha256")
    .update(`deposit|${sanitizeText(jobId, 128) || ""}|${amount}|${sanitizeText(currency, 8) || ""}`, "utf8")
    .digest("hex")
    .slice(0, 48);
}

function createSimulatedCheckoutSession({
  job,
  amount,
  currency,
  origin,
  now = () => new Date()
} = {}) {
  const sessionId = `sim_dep_${sanitizeText(job?.id, 64) || "job"}_${now().getTime()}`;
  const base = String(origin || "http://localhost").replace(/\/$/, "");
  return {
    provider: "simulated",
    sessionId,
    checkoutUrl: `${base}/simulated-deposit-checkout?session=${encodeURIComponent(sessionId)}&amount=${encodeURIComponent(String(amount))}&currency=${encodeURIComponent(String(currency || "USD"))}`
  };
}

function sanitizeMoneyValue(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }
  return Math.round(number * 100) / 100;
}

function sanitizeText(value, maxLength = 512) {
  if (typeof value === "string") {
    return value.trim().slice(0, maxLength);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return "";
}

function toIsoTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}
