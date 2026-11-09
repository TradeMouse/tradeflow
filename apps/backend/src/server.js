import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createProviderPipeline, ProviderRequestError } from "./provider-pipeline.js";
import { buildDeliveryMessagePreview, createDeliveryPipeline } from "./delivery-pipeline.js";
import { createBackendObservability, inferRoutePattern } from "./observability.js";
import { createProviderApiRouteSupport } from "./routes/provider-api.js";
import { createMediaApiRouteSupport } from "./routes/media-api.js";
import { createJobSendRouteSupport } from "./routes/job-send.js";
import {
  createDepositCheckoutSession,
  createJobDepositRouteSupport,
  normalizeDepositMetadata
} from "./routes/job-deposit.js";
import { createBillingRouteSupport } from "./routes/billing.js";
import { createMembersRouteSupport } from "./routes/members.js";
import { createAuthSessionRouteSupport } from "./routes/auth-session.js";
import { createPublicCustomerSignOffSupport } from "./routes/public-customer-signoff.js";
import { createPublicSmsConsentSupport } from "./routes/public-sms-consent.js";
import { JournalBackedJobStore } from "./storage/journal-backed-job-store.js";
import { FileBackedSmsConsentRegistry } from "./storage/file-backed-sms-consent-registry.js";
import { FileBackedBillingStore } from "./storage/file-backed-billing-store.js";
import { sanitizeString } from "./sanitize-string.js";
import {
  buildDecryptionKeys,
  decryptSensitiveFieldValue,
  encryptSensitiveFieldValue,
  readEncryptionKey,
  readEncryptionKeyRing
} from "./crypto/sensitive-field-codec.js";
import { clone } from "../../../packages/core/src/json.js";
import { decodeRouteParam } from "./utils/route-params.js";
import {
  authenticate,
  createSessionStore,
  resolveAuthTokenMap,
  resolveRequestOrg,
  shouldAllowInsecureDevAuthDefaults
} from "./auth.js";

const DEFAULT_PORT = 4180;
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_FILE = resolve(moduleDirectory, "../data/jobs.json");
const CUSTOMER_SIGNOFF_PAGE_PATH = resolve(moduleDirectory, "../../web/signoff.html");
// Shared by consent + sign-off: Blueprint Forge tokens and brand mark. Must stay
// allowlisted and present in the backend Docker image (see Dockerfile COPY).
const PUBLIC_PAGE_SHARED_ASSET_ROUTES = Object.freeze({
  "/src/public-tokens.css": {
    path: resolve(moduleDirectory, "../../web/src/public-tokens.css"),
    contentType: "text/css; charset=utf-8"
  },
  "/src/public-letter.css": {
    path: resolve(moduleDirectory, "../../web/src/public-letter.css"),
    contentType: "text/css; charset=utf-8"
  },
  "/assets/brand/tradeflow-mark.svg": {
    path: resolve(moduleDirectory, "../../web/assets/brand/tradeflow-mark.svg"),
    contentType: "image/svg+xml; charset=utf-8"
  }
});
const CUSTOMER_SIGNOFF_ASSET_ROUTES = Object.freeze({
  ...PUBLIC_PAGE_SHARED_ASSET_ROUTES,
  "/src/signoff.css": {
    path: resolve(moduleDirectory, "../../web/src/signoff.css"),
    contentType: "text/css; charset=utf-8"
  },
  "/src/signoff.js": {
    path: resolve(moduleDirectory, "../../web/src/signoff.js"),
    contentType: "text/javascript; charset=utf-8"
  },
  "/src/utils/sanitize.js": {
    path: resolve(moduleDirectory, "../../web/src/utils/sanitize.js"),
    contentType: "text/javascript; charset=utf-8"
  }
});
const CUSTOMER_SIGNOFF_DOCUMENT_ROUTES = new Set([
  "/signoff",
  "/signoff.html",
  "/customer-signoff",
  "/customer-signoff.html"
]);
const SMS_CONSENT_PAGE_PATH = resolve(moduleDirectory, "../../web/sms-consent.html");
const SMS_CONSENT_ASSET_ROUTES = Object.freeze({
  ...PUBLIC_PAGE_SHARED_ASSET_ROUTES,
  "/src/sms-consent.css": {
    path: resolve(moduleDirectory, "../../web/src/sms-consent.css"),
    contentType: "text/css; charset=utf-8"
  },
  "/src/sms-consent.js": {
    path: resolve(moduleDirectory, "../../web/src/sms-consent.js"),
    contentType: "text/javascript; charset=utf-8"
  },
  "/src/utils/sanitize.js": {
    path: resolve(moduleDirectory, "../../web/src/utils/sanitize.js"),
    contentType: "text/javascript; charset=utf-8"
  }
});
const SMS_CONSENT_DOCUMENT_ROUTES = new Set([
  "/sms-consent",
  "/sms-consent.html"
]);
const PRICING_PAGE_PATH = resolve(moduleDirectory, "../../web/pricing.html");
const SIGNUP_PAGE_PATH = resolve(moduleDirectory, "../../web/signup.html");
const ONBOARD_PAGE_PATH = resolve(moduleDirectory, "../../web/onboard.html");
const JOIN_PAGE_PATH = resolve(moduleDirectory, "../../web/join.html");
const BILLING_PUBLIC_DOCUMENT_ROUTES = Object.freeze({
  "/pricing": PRICING_PAGE_PATH,
  "/pricing.html": PRICING_PAGE_PATH,
  "/signup": SIGNUP_PAGE_PATH,
  "/signup.html": SIGNUP_PAGE_PATH,
  "/onboard": ONBOARD_PAGE_PATH,
  "/onboard.html": ONBOARD_PAGE_PATH,
  "/join": JOIN_PAGE_PATH,
  "/join.html": JOIN_PAGE_PATH
});
const BILLING_PUBLIC_ASSET_ROUTES = Object.freeze({
  ...PUBLIC_PAGE_SHARED_ASSET_ROUTES,
  "/src/public-legal.css": {
    path: resolve(moduleDirectory, "../../web/src/public-legal.css"),
    contentType: "text/css; charset=utf-8"
  }
});
const STATUS_SEQUENCE = Object.freeze([
  "draft",
  "recording_added",
  "transcribing",
  "extracting",
  "ready_for_review",
  "approved",
  "customer_signed_off"
]);
const OPERATIONAL_STATUSES = Object.freeze([
  "scheduled",
  "in_progress",
  "completed",
  "needs_follow_up"
]);
const ESTIMATE_REVISION_STATUS_TRANSITIONS = new Set([
  "approved->ready_for_review",
  "customer_signed_off->ready_for_review",
  "customer_signed_off->approved"
]);
const OPERATIONAL_STATUS_TRANSITIONS = new Set([
  "approved->scheduled",
  "approved->in_progress",
  "approved->completed",
  "approved->needs_follow_up",
  "customer_signed_off->scheduled",
  "customer_signed_off->in_progress",
  "customer_signed_off->completed",
  "customer_signed_off->needs_follow_up",
  "ready_for_review->scheduled",
  "ready_for_review->in_progress",
  "ready_for_review->completed",
  "ready_for_review->needs_follow_up",
  "scheduled->in_progress",
  "scheduled->needs_follow_up",
  "scheduled->completed",
  "scheduled->scheduled",
  "in_progress->completed",
  "in_progress->needs_follow_up",
  "in_progress->scheduled",
  "in_progress->in_progress",
  "needs_follow_up->scheduled",
  "needs_follow_up->in_progress",
  "needs_follow_up->completed",
  "needs_follow_up->needs_follow_up",
  "completed->needs_follow_up",
  "completed->completed"
]);
const SENSITIVE_JOB_FIELDS = Object.freeze([
  "customer.phone",
  "customer.address",
  "customer.email",
  "rawTranscript",
  // job.smsConsent carries the same category of PII as the SMS-consent
  // registry (Backend H9's registry fix landed in PR #50) but on the job
  // record itself - the registry's own copy is encrypted, this one wasn't.
  // Same field set as CONSENT_SENSITIVE_FIELDS in
  // file-backed-sms-consent-registry.js; tokenHash/status/timestamps stay
  // plaintext since they're needed for indexing (findBySmsConsentTokenHash
  // scans this field) and expiry checks.
  "smsConsent.requestedPhone",
  "smsConsent.approvedByName",
  "smsConsent.approvalNote",
  "smsConsent.note",
  // job.customerSignOff (the customer e-signature/estimate-approval flow) is
  // a distinct consent surface from smsConsent above, but carries the same
  // shape of PII (approver name, free-text notes) and was flagged as the
  // same class of exposure. No phone/email field exists on this object.
  "customerSignOff.approvedByName",
  "customerSignOff.approvalNote",
  "customerSignOff.note"
]);
// Fields the server writes as a side effect of its own flows (send, consent
// approval, sign-off, deposit checkout). A client PUT must never be able to
// blank these by omission - they're always carried forward from the
// existing stored record rather than trusted from the request body.
const SERVER_OWNED_JOB_FIELDS = Object.freeze([
  "customerSignOff",
  "smsConsent",
  "delivery",
  "depositRequested",
  "depositAmount",
  "depositCurrency",
  "depositStatus",
  "depositProvider",
  "depositSessionId",
  "depositCheckoutUrl",
  "depositRequestedAt",
  "depositUpdatedAt"
]);
const ALLOWED_STATUS = new Set([...STATUS_SEQUENCE, ...OPERATIONAL_STATUSES]);
const requestBodyLimit = readRequestBodyLimit(process.env.TRADEFLOW_REQUEST_BODY_LIMIT_BYTES);
const mediaUploadByteLimit = readMediaUploadLimit(process.env.TRADEFLOW_BACKEND_MEDIA_MAX_UPLOAD_BYTES);
const transcriptPersistenceMode = readTranscriptPersistenceMode(process.env.TRADEFLOW_BACKEND_TRANSCRIPT_POLICY);
const persistenceStrictMode = readBooleanFlag(process.env.TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE);
const customerSignOffPageBaseUrl = sanitizeString(process.env.TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL, 2_000) || "";
const smsConsentPageBaseUrl = sanitizeString(process.env.TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL, 2_000) || "";
const trustedRequestHosts = parseTrustedRequestHosts(process.env.TRADEFLOW_BACKEND_TRUSTED_REQUEST_HOSTS);
const customerSignOffTokenTtlMs = readDurationMs(
  process.env.TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS,
  604_800_000,
  { min: 1, max: 2_592_000_000 }
);
const smsConsentTokenTtlMs = readDurationMs(
  process.env.TRADEFLOW_SMS_CONSENT_TOKEN_TTL_MS,
  604_800_000,
  { min: 1, max: 2_592_000_000 }
);
const publicSmsConsentOrgId = sanitizeString(process.env.TRADEFLOW_PUBLIC_SMS_CONSENT_ORG_ID, 128) || "";
const encryptionKey = readEncryptionKey(process.env.TRADEFLOW_BACKEND_ENCRYPTION_KEY);
const encryptionKeyRing = readEncryptionKeyRing(process.env.TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING);
const decryptionKeys = buildDecryptionKeys({ primaryKey: encryptionKey, keyRing: encryptionKeyRing });

const port = readPort(process.env.TRADEFLOW_BACKEND_PORT ?? process.env.PORT);
const dataFile = resolve(process.env.TRADEFLOW_BACKEND_DATA_FILE || DEFAULT_DATA_FILE);
const smsConsentRegistryFile = resolve(
  process.env.TRADEFLOW_BACKEND_SMS_CONSENT_FILE || `${dataFile}.sms-consents.json`
);
const billingStoreFile = resolve(
  process.env.TRADEFLOW_BACKEND_BILLING_FILE || `${dataFile}.billing.json`
);
const sessionFile = resolve(
  process.env.TRADEFLOW_AUTH_SESSION_FILE || `${dataFile}.sessions.json`
);
const mediaDirectory = resolve(process.env.TRADEFLOW_BACKEND_MEDIA_DIR || resolve(dirname(dataFile), "media"));
const storageMode = readStorageMode(process.env.TRADEFLOW_BACKEND_STORAGE_MODE);
const storageLogFile = resolve(
  process.env.TRADEFLOW_BACKEND_STORAGE_LOG_FILE || `${dataFile}.wal.jsonl`
);
const storageCompactionMaxOps = readStorageCompactionLimit(
  process.env.TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS,
  500,
  { min: 10, max: 1_000_000 }
);
const storageCompactionMaxBytes = readStorageCompactionLimit(
  process.env.TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES,
  5_242_880,
  { min: 1_024, max: 512_000_000 }
);
const allowInsecureDevAuthDefaults = shouldAllowInsecureDevAuthDefaults({
  requested: readBooleanFlag(process.env.TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS),
  localContext: readBooleanFlag(process.env.TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT),
  nodeEnv: process.env.NODE_ENV
});
const tokenMap = resolveAuthTokenMap(process.env.TRADEFLOW_AUTH_TOKENS, {
  allowInsecureDefaults: allowInsecureDevAuthDefaults
});
const sessionAccessTtlMs = readSessionDurationMs(
  process.env.TRADEFLOW_AUTH_SESSION_TTL_SECONDS,
  900,
  { min: 1, max: 86_400 }
);
const sessionRefreshTtlMs = readSessionDurationMs(
  process.env.TRADEFLOW_AUTH_REFRESH_TTL_SECONDS,
  86_400,
  { min: 1, max: 2_592_000 }
);
const sessionStore = createSessionStore({
  accessTtlMs: sessionAccessTtlMs,
  refreshTtlMs: sessionRefreshTtlMs,
  now: resolveAuthClock(),
  filePath: sessionFile
});
const providerPipeline = createProviderPipeline({ env: process.env, fetchImpl: globalThis.fetch });
const deliveryPipeline = createDeliveryPipeline({ env: process.env, fetchImpl: globalThis.fetch });
const providerRequestLimiter = createProviderRequestLimiter({
  maxRequests: readProviderRateLimit(process.env.TRADEFLOW_PROVIDER_RATE_LIMIT_REQUESTS, 20, {
    min: 1,
    max: 10_000
  }),
  windowMs: readProviderRateLimit(process.env.TRADEFLOW_PROVIDER_RATE_LIMIT_WINDOW_MS, 60_000, {
    min: 1_000,
    max: 86_400_000
  })
});
// The public sign-off/consent surface (no auth required by design) had no
// abuse control at all: every token lookup scans every record of every org,
// and the unauthenticated consent-issue/approve routes rewrite the whole
// registry file per request -- a cheap CPU/disk amplification vector with
// no cost to the caller. Rate-limit it per client address.
const publicRequestLimiter = createProviderRequestLimiter({
  maxRequests: readProviderRateLimit(process.env.TRADEFLOW_PUBLIC_RATE_LIMIT_REQUESTS, 30, {
    min: 1,
    max: 10_000
  }),
  windowMs: readProviderRateLimit(process.env.TRADEFLOW_PUBLIC_RATE_LIMIT_WINDOW_MS, 60_000, {
    min: 1_000,
    max: 86_400_000
  })
});
// Edge Caddy stays the stock image, which has no HTTP rate_limit directive.
// This bucket is the stand-in: every non-health request from a client address
// shares one window, so a flood of authenticated API calls, sign-in attempts,
// or static page fetches is rejected before the handler reads a body. Public
// and provider limiters above stay tighter special cases inside this budget.
const apiRequestLimiter = createProviderRequestLimiter({
  maxRequests: readProviderRateLimit(process.env.TRADEFLOW_API_RATE_LIMIT_REQUESTS, 120, {
    min: 1,
    max: 10_000
  }),
  windowMs: readProviderRateLimit(process.env.TRADEFLOW_API_RATE_LIMIT_WINDOW_MS, 60_000, {
    min: 1_000,
    max: 86_400_000
  })
});
const observability = createBackendObservability({
  logLevel: process.env.TRADEFLOW_BACKEND_LOG_LEVEL || process.env.TRADEFLOW_LOG_LEVEL || "info"
});
const smsConsentRegistry = new FileBackedSmsConsentRegistry({
  filePath: smsConsentRegistryFile,
  encryptionKey,
  decryptionKeys
});
const billingStore = new FileBackedBillingStore({
  filePath: billingStoreFile
});
function authenticateRequest(request, requestTokenMap = tokenMap, requestSessionStore = sessionStore) {
  // Access codes are sign-in credentials, not API bearer tokens. A restarted
  // process reloads durable sessions so a device refresh token still works.
  return authenticate(request, requestTokenMap, requestSessionStore);
}

const billingRoutes = createBillingRouteSupport({
  authenticate: authenticateRequest,
  resolveRequestOrg,
  readJsonBody,
  readRawBody,
  writeJson,
  billingStore,
  resolveRequestOrigin,
  sanitizeString,
  tokenMap,
  sessionStore,
  deliveryPipeline
});

async function reserveVoiceEstimate(request) {
  const entitled = await billingRoutes.assertOrgEntitled(request, { feature: "providers" });
  if (!entitled.ok) {
    return entitled;
  }
  return billingStore.consumeVoiceEstimate(entitled.orgId);
}

async function releaseVoiceEstimate(request) {
  const entitled = await billingRoutes.assertOrgEntitled(request, { feature: "providers" });
  if (!entitled.ok || !entitled.orgId) {
    return { ok: false };
  }
  return billingStore.releaseVoiceEstimate(entitled.orgId);
}

const providerRoutes = createProviderApiRouteSupport({
  authenticate: authenticateRequest,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  providerPipeline,
  providerRequestLimiter,
  observability,
  sanitizeString,
  sanitizeProviderMetricReason,
  ProviderRequestError,
  tokenMap,
  sessionStore,
  assertOrgEntitled: (request, options) => billingRoutes.assertOrgEntitled(request, options),
  reserveVoiceEstimate: (request) => reserveVoiceEstimate(request),
  releaseVoiceEstimate: (request) => releaseVoiceEstimate(request)
});
const mediaRoutes = createMediaApiRouteSupport({
  authenticate: authenticateRequest,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  mediaDirectory,
  mediaUploadByteLimit,
  sanitizeString,
  sanitizeOrgId,
  sanitizePositiveInteger,
  tokenMap,
  sessionStore
});
const publicCustomerSignOff = createPublicCustomerSignOffSupport({
  getStore,
  readOptionalJsonBody,
  writeJson,
  sanitizeString,
  roundMoney,
  toFiniteNumber,
  customerSignOffTokenTtlMs,
  customerSignOffPageBaseUrl
});
const publicSmsConsent = createPublicSmsConsentSupport({
  getStore,
  readOptionalJsonBody,
  writeJson,
  sanitizeString,
  roundMoney,
  toFiniteNumber,
  smsConsentTokenTtlMs,
  smsConsentPageBaseUrl,
  publicCustomerSignOff,
  deliveryPipeline,
  resolveRequestOrigin,
  normalizeDelivery
});
const jobSendRoutes = createJobSendRouteSupport({
  authenticate: authenticateRequest,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  getStore,
  sanitizeString,
  sanitizePositiveInteger,
  resolveRequestOrigin,
  publicCustomerSignOff,
  deliveryPipeline,
  observability,
  sanitizeProviderMetricReason,
  normalizeDelivery,
  publicSmsConsent,
  smsConsentRegistry,
  smsConsentPageBaseUrl,
  persistenceStrictMode,
  tokenMap,
  sessionStore,
  assertOrgEntitled: (request, options) => billingRoutes.assertOrgEntitled(request, options),
  recordSuccessfulSmsSend: (orgId, options) => billingRoutes.recordSuccessfulSmsSend(orgId, options)
});
const jobDepositRoutes = createJobDepositRouteSupport({
  authenticate: authenticateRequest,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  getStore,
  sanitizeString,
  sanitizeMoney,
  roundMoney,
  resolveRequestOrigin,
  createCheckoutSession: createDepositCheckoutSession,
  tokenMap,
  sessionStore,
  assertOrgEntitled: (request, options) => billingRoutes.assertOrgEntitled(request, options)
});
const authSessionRoutes = createAuthSessionRouteSupport({
  readJsonBody,
  writeJson,
  sanitizeString,
  sessionStore,
  tokenMap,
  resolveDynamicAccessCode: (accessCode) => billingStore.findPrincipalByAccessCode(accessCode),
  onAccessCodeSignedIn: (accessCode) => billingStore.recordAccessCodeSignIn(accessCode)
});
const membersRoutes = createMembersRouteSupport({
  authenticate: authenticateRequest,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  billingStore,
  sessionStore,
  tokenMap,
  resolveRequestOrigin,
  publicAppBaseUrl: sanitizeString(process.env.TRADEFLOW_PUBLIC_APP_BASE_URL, 2_000) || ""
});
let store = null;

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://localhost");
  setCorsHeaders(response, url.pathname);
  const route = inferRoutePattern(request.method, url.pathname);
  const requestContext = observability.createRequestContext(request, {
    route,
    path: url.pathname
  });
  response.setHeader("x-tradeflow-request-id", requestContext.requestId);
  if (requestContext.clientRequestId) {
    response.setHeader("x-tradeflow-client-request-id", requestContext.clientRequestId);
  }
  const requestStartedAt = observability.startTimer();

  try {
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }

    // Health probes (compose, load balancers) must not consume or trip the
    // client budget. Everything else — API, auth, metrics, static pages —
    // does, keyed by the immediate client address.
    if (!isHealthRoute(url.pathname)) {
      const clientKey = resolvePublicRateLimitClientKey(request);
      if (!apiRequestLimiter.allow({ orgId: clientKey, capability: "api" })) {
        observability.log("warn", "api_route_rate_limited", {
          requestId: requestContext.requestId,
          method: request.method,
          route: requestContext.route,
          path: url.pathname
        });
        writeJson(response, 429, { error: "Too many requests" });
        return;
      }
    }

    if (isPublicUnauthenticatedRoute(url.pathname)) {
      const clientKey = resolvePublicRateLimitClientKey(request);
      if (!publicRequestLimiter.allow({ orgId: clientKey, capability: "public" })) {
        observability.log("warn", "public_route_rate_limited", {
          requestId: requestContext.requestId,
          method: request.method,
          route: requestContext.route,
          path: url.pathname
        });
        writeJson(response, 429, { error: "Too many requests" });
        return;
      }
    }

    if (request.method === "GET" && url.pathname === "/health/ready") {
      const readiness = await getStore().getReadinessStatus();
      const providerReadiness = providerPipeline.getReadinessSnapshot();
      const deliveryReadiness = deliveryPipeline.getReadinessSnapshot();
      const persistenceReady = !persistenceStrictMode || readiness.persistence.persisted;
      const providerReady = !providerReadiness.strictMode || providerReadiness.ready;
      const deliveryReady = !deliveryReadiness.strictMode || deliveryReadiness.ready;
      const emailConfigured = Boolean(deliveryReadiness?.email?.configured);
      const signupEmailReady = !isProductionNodeEnv(process.env.NODE_ENV) || emailConfigured;
      const ready = persistenceReady && providerReady && deliveryReady && signupEmailReady;
      writeJson(response, ready ? 200 : 503, {
        ready,
        service: "tradeflow-backend",
        time: new Date().toISOString(),
        persistenceStrictMode,
        persistence: readiness.persistence,
        providerReadiness,
        signupEmailReady,
        emailConfigured,
        deliveryReadiness: redactDeliveryReadinessForPublicHealth(deliveryReadiness)
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/health") {
      const providerReadiness = providerPipeline.getReadinessSnapshot();
      const deliveryReadiness = deliveryPipeline.getReadinessSnapshot();
      writeJson(response, 200, {
        ok: true,
        service: "tradeflow-backend",
        time: new Date().toISOString(),
        persistenceStrictMode,
        persistence: getStore().getPersistenceSnapshot(),
        providerReadiness,
        deliveryReadiness: redactDeliveryReadinessForPublicHealth(deliveryReadiness)
      });
      return;
    }

    if (CUSTOMER_SIGNOFF_DOCUMENT_ROUTES.has(url.pathname)) {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await serveStaticFile(response, {
        path: CUSTOMER_SIGNOFF_PAGE_PATH,
        contentType: "text/html; charset=utf-8"
      });
      return;
    }

    if (SMS_CONSENT_DOCUMENT_ROUTES.has(url.pathname)) {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await serveStaticFile(response, {
        path: SMS_CONSENT_PAGE_PATH,
        contentType: "text/html; charset=utf-8"
      });
      return;
    }

    if (Object.prototype.hasOwnProperty.call(CUSTOMER_SIGNOFF_ASSET_ROUTES, url.pathname)) {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await serveStaticFile(response, CUSTOMER_SIGNOFF_ASSET_ROUTES[url.pathname]);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(SMS_CONSENT_ASSET_ROUTES, url.pathname)) {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await serveStaticFile(response, SMS_CONSENT_ASSET_ROUTES[url.pathname]);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(BILLING_PUBLIC_DOCUMENT_ROUTES, url.pathname)) {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await serveStaticFile(response, {
        path: BILLING_PUBLIC_DOCUMENT_ROUTES[url.pathname],
        contentType: "text/html; charset=utf-8"
      });
      return;
    }

    if (Object.prototype.hasOwnProperty.call(BILLING_PUBLIC_ASSET_ROUTES, url.pathname)) {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await serveStaticFile(response, BILLING_PUBLIC_ASSET_ROUTES[url.pathname]);
      return;
    }

    const membersRoute = membersRoutes.parseMembersRoute(url.pathname);
    if (membersRoute) {
      await membersRoutes.handleMembersRequest(request, response, membersRoute);
      return;
    }

    const billingRoute = billingRoutes.parseBillingRoute(url.pathname);
    if (billingRoute) {
      await billingRoutes.handleBillingRequest(request, response, {
        action: billingRoute.action,
        requestContext
      });
      return;
    }

    const publicCustomerSignOffRoute = publicCustomerSignOff.parsePublicCustomerSignOffRoute(url.pathname);
    if (publicCustomerSignOffRoute) {
      if (publicCustomerSignOffRoute.action === "lookup") {
        if (request.method !== "GET") {
          writeJson(response, 405, { error: "Method not allowed" });
          return;
        }

        await publicCustomerSignOff.handlePublicCustomerSignOffLookupRequest(response, {
          token: publicCustomerSignOffRoute.token
        });
        return;
      }

      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await publicCustomerSignOff.handlePublicCustomerSignOffApprovalRequest(request, response, {
        token: publicCustomerSignOffRoute.token
      });
      return;
    }

    const authSessionRoute = authSessionRoutes.parseAuthSessionRoute(url.pathname);
    if (authSessionRoute) {
      await authSessionRoutes.handleAuthSessionRequest(request, response, authSessionRoute);
      return;
    }

    if (request.method === "GET" && url.pathname === "/metrics") {
      const auth = authenticateRequest(request, tokenMap, sessionStore);
      if (!auth.ok) {
        writeJson(response, auth.status, { error: auth.error });
        return;
      }

      const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
      if (!orgResolution.ok) {
        writeJson(response, 403, { error: orgResolution.error });
        return;
      }

      writeJson(response, 200, {
        service: "tradeflow-backend",
        time: new Date().toISOString(),
        metrics: observability.snapshot()
      });
      return;
    }

    if (url.pathname === "/api/orgs/data" || url.pathname === "/api/orgs/data/retention") {
      const owner = await billingRoutes.assertOrgOwner(request);
      if (!owner.ok) {
        writeJson(response, owner.status, { error: owner.error, code: owner.code });
        return;
      }
      const orgResolution = { orgId: owner.orgId };

      const isRetentionRoute = url.pathname === "/api/orgs/data/retention";
      const expectedMethod = isRetentionRoute ? "POST" : "DELETE";
      if (request.method !== expectedMethod) {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      const purgeResult = await getStore().deleteByOrg(orgResolution.orgId);
      if (!purgeResult.ok) {
        writeJson(response, purgeResult.status, {
          error: purgeResult.error,
          persistence: purgeResult.persistence
        });
        return;
      }

      const smsConsentCleanup = await smsConsentRegistry.deleteByOrg(orgResolution.orgId);
      if (!smsConsentCleanup.ok) {
        observability.log("warn", "sms_consent_registry_purge_failed", {
          requestId: requestContext.requestId,
          orgId: orgResolution.orgId,
          reason: sanitizeProviderMetricReason(smsConsentCleanup.error || "sms_consent_registry_purge_failed"),
          statusCode: smsConsentCleanup.status
        });
      }

      const mediaCleanup = await mediaRoutes.purgeOrgMediaDirectory(orgResolution.orgId);
      if (!mediaCleanup.ok) {
        observability.log("warn", "org_media_purge_failed", {
          requestId: requestContext.requestId,
          orgId: orgResolution.orgId,
          reason: sanitizeProviderMetricReason(mediaCleanup.error || "media_purge_failed"),
          statusCode: mediaCleanup.status
        });
      }

      writeJson(response, 200, {
        ok: true,
        orgId: orgResolution.orgId,
        mode: isRetentionRoute ? "retention" : "purge",
        deletedCount: purgeResult.deletedCount || 0,
        smsConsentsRemovedCount: smsConsentCleanup.deletedCount || 0,
        mediaRemovedCount: mediaCleanup.removedCount || 0,
        mediaPurged: Boolean(mediaCleanup.ok && mediaCleanup.purged),
        persistence: purgeResult.persistence
      });
      return;
    }

    const providerRoute = providerRoutes.parseProviderApiRoute(url.pathname);
    if (providerRoute) {
      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await providerRoutes.handleProviderRequest(request, response, {
        action: providerRoute.action,
        requestContext
      });
      return;
    }

    const mediaRoute = mediaRoutes.parseMediaApiRoute(url.pathname);
    if (mediaRoute) {
      if ((mediaRoute.action === "upload" && request.method !== "POST") || (mediaRoute.action === "read" && request.method !== "GET")) {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await mediaRoutes.handleMediaRequest(request, response, {
        ...mediaRoute,
        requestOrigin: resolveRequestOrigin(request)
      });
      return;
    }

    if (url.pathname === "/api/customer-signoffs") {
      const token = sanitizeString(url.searchParams.get("token"), 256) || "";
      if (!token) {
        writeJson(response, 422, { error: "Customer sign-off token is required" });
        return;
      }

      if (request.method === "GET") {
        await publicCustomerSignOff.handlePublicCustomerSignOffLookupRequest(response, {
          token
        });
        return;
      }

      if (request.method === "POST") {
        await publicCustomerSignOff.handlePublicCustomerSignOffApprovalRequest(request, response, {
          token
        });
        return;
      }

      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    if (url.pathname === "/api/customer-signoffs/approve" && request.method === "POST") {
      const token = sanitizeString(url.searchParams.get("token"), 256) || "";
      if (!token) {
        writeJson(response, 422, { error: "Customer sign-off token is required" });
        return;
      }

      await publicCustomerSignOff.handlePublicCustomerSignOffApprovalRequest(request, response, {
        token
      });
      return;
    }
    if (url.pathname === "/api/sms-consents/public") {
      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await handlePublicSmsConsentIssueRequest(response, {
        requestOrigin: resolveRequestOrigin(request)
      });
      return;
    }
    if (url.pathname === "/api/sms-consents") {
      const token = sanitizeString(url.searchParams.get("token"), 256) || "";

      if (request.method === "GET") {
        if (!token) {
          writeJson(response, 422, { error: "SMS consent token is required" });
          return;
        }

        await handlePublicSmsConsentLookupRequest(response, {
          token
        });
        return;
      }

      if (request.method === "POST") {
        if (!token) {
          // A session token must first be minted via GET /api/sms-consents/public
          // (or issued alongside a job send). Accepting an org/consent write here
          // with no token let any caller forge an approved consent record for an
          // arbitrary org and phone number with no proof of ownership.
          writeJson(response, 422, { error: "SMS consent token is required" });
          return;
        }
        await handlePublicSmsConsentApprovalRequest(request, response, {
          token,
          requestOrigin: resolveRequestOrigin(request),
          requestContext
        });
        return;
      }

      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }
    if (url.pathname === "/api/sms-consents/approve" && request.method === "POST") {
      const token = sanitizeString(url.searchParams.get("token"), 256) || "";
      if (!token) {
        writeJson(response, 422, { error: "SMS consent token is required" });
        return;
      }

      await handlePublicSmsConsentApprovalRequest(request, response, {
        token,
        requestOrigin: resolveRequestOrigin(request),
        requestContext
      });
      return;
    }
    if (url.pathname === "/api/jobs" && request.method === "GET") {
      const auth = authenticateRequest(request, tokenMap, sessionStore);
      if (!auth.ok) {
        writeJson(response, auth.status, { error: auth.error });
        return;
      }

      const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
      if (!orgResolution.ok) {
        writeJson(response, 403, { error: orgResolution.error });
        return;
      }

      const result = await getStore().listByOrg(orgResolution.orgId);
      writeJson(response, 200, result);
      return;
    }

    const jobSendRoute = jobSendRoutes.parseJobSendRoute(url.pathname);
    if (jobSendRoute) {
      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await jobSendRoutes.handleJobSendRequest(request, response, {
        jobId: jobSendRoute.jobId,
        requestContext
      });
      return;
    }

    const jobDepositStatusRoute = jobDepositRoutes.parseJobDepositStatusRoute(url.pathname);
    if (jobDepositStatusRoute) {
      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await jobDepositRoutes.handleJobDepositStatusRequest(request, response, {
        jobId: jobDepositStatusRoute.jobId,
        requestContext
      });
      return;
    }

    const jobDepositRoute = jobDepositRoutes.parseJobDepositRoute(url.pathname);
    if (jobDepositRoute) {
      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await jobDepositRoutes.handleJobDepositRequest(request, response, {
        jobId: jobDepositRoute.jobId,
        requestContext
      });
      return;
    }

    const jobId = parseJobId(url.pathname);
    if (jobId) {
      const auth = authenticateRequest(request, tokenMap, sessionStore);
      if (!auth.ok) {
        writeJson(response, auth.status, { error: auth.error });
        return;
      }

      const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
      if (!orgResolution.ok) {
        writeJson(response, 403, { error: orgResolution.error });
        return;
      }

      if (request.method === "GET") {
        const result = await getStore().findByOrgAndId(orgResolution.orgId, jobId);
        if (!result.job) {
          writeJson(response, 404, {
            error: "Job not found",
            persistence: result.persistence
          });
          return;
        }

        writeJson(response, 200, result);
        return;
      }

      if (request.method === "PUT") {
        let payload;
        try {
          payload = await readJsonBody(request);
        } catch (error) {
          writeJson(response, 400, { error: error.message });
          return;
        }

        if (payload && typeof payload === "object" && payload.id && String(payload.id) !== jobId) {
          writeJson(response, 409, {
            error: "Job id in payload must match path id"
          });
          return;
        }

        const existingResult = await getStore().findByOrgAndId(orgResolution.orgId, jobId);
        const result = await getStore().upsert(orgResolution.orgId, {
          ...payload,
          ...preserveOmittedServerOwnedJobFields(payload, existingResult.job),
          id: jobId
        });

        if (!result.ok) {
          writeJson(response, result.status, {
            error: result.error,
            persistence: result.persistence
          });
          return;
        }

        writeJson(response, 200, {
          job: result.job,
          persistence: result.persistence
        });
        return;
      }

      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    writeJson(response, 404, { error: "Not found" });
  } catch (error) {
    const isClientError = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500;
    const statusCode = isClientError ? error.statusCode : 500;

    observability.log(isClientError ? "warn" : "error", isClientError ? "http_client_error" : "http_unhandled_error", {
      requestId: requestContext.requestId,
      method: requestContext.method,
      route,
      path: requestContext.path,
      orgId: requestContext.orgId,
      statusCode,
      error: sanitizeString(error?.message, 240) || "unknown"
    });

    writeJson(response, statusCode, isClientError
      ? { error: sanitizeString(error?.message, 240) || "Bad request" }
      : {
          error: "Internal server error",
          detail: sanitizeString(error?.message, 240) || "unknown"
        });
  } finally {
    observability.recordHttpRequest({
      requestContext,
      route,
      statusCode: response.statusCode,
      durationMs: observability.elapsedMs(requestStartedAt)
    });
  }
});

Promise.all([
  sessionStore.hydrate(),
  billingStore.warm().catch(() => {
    // Non-fatal: the first billing call retries the load.
  })
]).then(() => {
  server.listen(resolveListenOptions(port), () => {
    const address = server.address();
    const boundPort = typeof address === "object" && address ? address.port : port;
    observability.log("info", "backend_startup", {
      port: boundPort,
      baseUrl: `http://localhost:${boundPort}`,
      dataFile,
      storageMode,
      storageLogFile: storageMode === "journal" ? storageLogFile : "",
      sessionFile
    });
  });
});

function resolveListenOptions(fallbackPort) {
  // Test harness reserves a port and passes the listening fd as stdio[3]
  // (TRADEFLOW_BACKEND_LISTEN_FD) so there is no bind→close→spawn TOCTOU race.
  const listenFd = Number.parseInt(String(process.env.TRADEFLOW_BACKEND_LISTEN_FD || "").trim(), 10);
  if (Number.isInteger(listenFd) && listenFd >= 0) {
    return { fd: listenFd };
  }

  return fallbackPort;
}

function resolveAuthClock() {
  // Integration tests can advance session expiry without wall-clock sleeps by
  // writing milliseconds to a clock file. Disabled unless explicitly opted in
  // so production never honors an attacker-controlled path.
  const clockFile = String(process.env.TRADEFLOW_AUTH_CLOCK_FILE || "").trim();
  const allowTestClock = String(process.env.TRADEFLOW_AUTH_ALLOW_TEST_CLOCK || "").trim().toLowerCase();
  if (
    !clockFile
    || (allowTestClock !== "1" && allowTestClock !== "true")
    || isProductionNodeEnv(process.env.NODE_ENV)
  ) {
    return () => Date.now();
  }

  return () => {
    try {
      const parsed = Number.parseInt(readFileSync(clockFile, "utf8").trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    } catch {
      // Fall through to wall clock if the file is missing/unreadable.
    }

    return Date.now();
  };
}

function isProductionNodeEnv(nodeEnv) {
  const normalized = String(nodeEnv || "").trim().toLowerCase();
  return normalized === "production" || normalized === "prod";
}

function sanitizeProviderMetricReason(value) {
  const normalized = (sanitizeString(value, 160) || "")
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_:/-]/g, "")
    .slice(0, 120);

  return normalized || "unknown";
}

function getStore() {
  if (!store) {
    if (storageMode === "journal") {
      store = new JournalBackedJobStore({
        filePath: dataFile,
        walFilePath: storageLogFile,
        strictPersistenceMode: persistenceStrictMode,
        compactionMaxOps: storageCompactionMaxOps,
        compactionMaxBytes: storageCompactionMaxBytes,
        helpers: {
          clone,
          normalizeJob,
          recordKey,
          createPersistenceStatus,
          isValidStatusTransition,
          tryParseJson,
          isStoreSnapshot,
          deserializePersistedRecord: (entry) =>
            deserializePersistedRecord(entry, { encryptionKey, decryptionKeys }),
          serializeRecordForPersistence: (record) =>
            serializeRecordForPersistence(record, encryptionKey),
          buildTemporaryStorePath,
          buildCorruptStoreBackupPath,
          quarantineCorruptStoreFile
        }
      });
    } else {
      store = new FileBackedJobStore({
        filePath: dataFile,
        encryptionKey,
        decryptionKeys,
        strictPersistenceMode: persistenceStrictMode
      });
    }
  }

  return store;
}

class FileBackedJobStore {
  #filePath;
  #encryptionKey;
  #decryptionKeys;
  #strictPersistenceMode;
  #strictWriteQueue = Promise.resolve();
  #records = new Map();
  #loaded = false;
  #loadPromise = null;
  #writeQueue = Promise.resolve(createPersistenceStatus({
    attempted: false,
    persisted: true,
    reason: "initial_state"
  }));
  #lastPersistence = createPersistenceStatus({
    attempted: false,
    persisted: true,
    reason: "initial_state"
  });

  constructor({ filePath, encryptionKey, decryptionKeys, strictPersistenceMode }) {
    this.#filePath = filePath;
    this.#encryptionKey = encryptionKey || null;
    this.#decryptionKeys = Array.isArray(decryptionKeys) ? decryptionKeys : [];
    this.#strictPersistenceMode = Boolean(strictPersistenceMode);
  }

  async listByOrg(orgId) {
    await this.#ensureLoaded();

    const jobs = [];
    for (const record of this.#records.values()) {
      if (record.orgId !== orgId) {
        continue;
      }
      jobs.push(clone(record.job));
    }

    return {
      jobs,
      persistence: clone(this.#lastPersistence)
    };
  }

  async findByOrgAndId(orgId, id) {
    await this.#ensureLoaded();

    const key = recordKey(orgId, id);
    const record = this.#records.get(key);
    const matchesRequest = record && record.orgId === orgId && record.job?.id === id;

    return {
      job: matchesRequest ? clone(record.job) : null,
      persistence: clone(this.#lastPersistence)
    };
  }

  async findByCustomerSignOffTokenHash(tokenHash) {
    await this.#ensureLoaded();

    const normalizedTokenHash = sanitizeString(tokenHash, 128);
    if (!normalizedTokenHash) {
      return {
        orgId: null,
        job: null,
        persistence: clone(this.#lastPersistence)
      };
    }

    for (const record of this.#records.values()) {
      if (sanitizeString(record.job?.customerSignOff?.tokenHash, 128) === normalizedTokenHash) {
        return {
          orgId: record.orgId,
          job: clone(record.job),
          persistence: clone(this.#lastPersistence)
        };
      }
    }

    return {
      orgId: null,
      job: null,
      persistence: clone(this.#lastPersistence)
    };
  }

  async findBySmsConsentTokenHash(tokenHash) {
    await this.#ensureLoaded();

    const normalizedTokenHash = sanitizeString(tokenHash, 128);
    if (!normalizedTokenHash) {
      return {
        orgId: null,
        job: null,
        persistence: clone(this.#lastPersistence)
      };
    }

    for (const record of this.#records.values()) {
      if (sanitizeString(record.job?.smsConsent?.tokenHash, 128) === normalizedTokenHash) {
        return {
          orgId: record.orgId,
          job: clone(record.job),
          persistence: clone(this.#lastPersistence)
        };
      }
    }

    return {
      orgId: null,
      job: null,
      persistence: clone(this.#lastPersistence)
    };
  }

  async upsert(orgId, rawJob) {
    await this.#ensureLoaded();

    const normalizedJob = normalizeJob(rawJob);
    if (!normalizedJob) {
      return {
        ok: false,
        status: 422,
        error: "Invalid job payload",
        persistence: clone(this.#lastPersistence)
      };
    }

    if (this.#strictPersistenceMode) {
      return this.#runStrictUpsert(orgId, normalizedJob);
    }

    const validation = this.#validateUpsert(orgId, normalizedJob);
    if (!validation.ok) {
      return validation.result;
    }

    this.#records.set(validation.key, this.#createRecord(orgId, normalizedJob));
    const persistence = await this.#persist(this.#records);

    return {
      ok: true,
      status: 200,
      job: clone(normalizedJob),
      persistence
    };
  }

  async deleteByOrg(orgId) {
    await this.#ensureLoaded();

    const normalizedOrgId = sanitizeString(orgId, 128) || "";
    if (!normalizedOrgId) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: clone(this.#lastPersistence)
      };
    }

    const deletion = this.#splitRecordsByOrg(normalizedOrgId);
    if (deletion.deletedJobs.length === 0) {
      return {
        ok: true,
        status: 200,
        deletedCount: 0,
        deletedJobs: [],
        persistence: clone(this.#lastPersistence)
      };
    }

    if (this.#strictPersistenceMode) {
      return this.#runStrictDelete(deletion);
    }

    this.#records = deletion.remainingRecords;
    const persistence = await this.#persist(this.#records);
    return {
      ok: true,
      status: 200,
      deletedCount: deletion.deletedJobs.length,
      deletedJobs: deletion.deletedJobs.map((job) => clone(job)),
      persistence
    };
  }

  getPersistenceSnapshot() {
    return clone(this.#lastPersistence);
  }

  async getReadinessStatus() {
    await this.#ensureLoaded();
    return {
      persistence: clone(this.#lastPersistence)
    };
  }

  #createRecord(orgId, job) {
    return {
      orgId,
      job,
      updatedAt: new Date().toISOString(),
      encryptedFallback: null
    };
  }

  #validateUpsert(orgId, normalizedJob) {
    const key = recordKey(orgId, normalizedJob.id);
    const existing = this.#records.get(key);
    const matchingExisting = existing && existing.orgId === orgId && existing.job?.id === normalizedJob.id
      ? existing
      : null;

    if (!matchingExisting && normalizedJob.status !== "draft") {
      return {
        ok: false,
        result: {
          ok: false,
          status: 409,
          error: "New jobs must start in draft status",
          persistence: clone(this.#lastPersistence)
        }
      };
    }

    if (
      matchingExisting
      && !isValidStatusTransition(matchingExisting.job.status, normalizedJob.status)
    ) {
      return {
        ok: false,
        result: {
          ok: false,
          status: 409,
          error: `Invalid status transition: ${matchingExisting.job.status} -> ${normalizedJob.status}`,
          persistence: clone(this.#lastPersistence)
        }
      };
    }

    return {
      ok: true,
      key
    };
  }

  async #runStrictUpsert(orgId, normalizedJob) {
    const operation = this.#strictWriteQueue.then(async () => {
      const validation = this.#validateUpsert(orgId, normalizedJob);
      if (!validation.ok) {
        return validation.result;
      }

      const candidateRecords = new Map(this.#records);
      candidateRecords.set(validation.key, this.#createRecord(orgId, normalizedJob));

      const persistence = await this.#persist(candidateRecords);
      if (!persistence.persisted) {
        return {
          ok: false,
          status: 503,
          error: `Durable persistence required in strict mode (${persistence.reason})`,
          persistence
        };
      }

      this.#records = candidateRecords;

      return {
        ok: true,
        status: 200,
        job: clone(normalizedJob),
        persistence
      };
    });

    this.#strictWriteQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async #runStrictDelete(deletion) {
    const operation = this.#strictWriteQueue.then(async () => {
      const candidateRecords = new Map(deletion.remainingRecords);
      const persistence = await this.#persist(candidateRecords);
      if (!persistence.persisted) {
        return {
          ok: false,
          status: 503,
          error: `Durable persistence required in strict mode (${persistence.reason})`,
          persistence
        };
      }

      this.#records = candidateRecords;
      return {
        ok: true,
        status: 200,
        deletedCount: deletion.deletedJobs.length,
        deletedJobs: deletion.deletedJobs.map((job) => clone(job)),
        persistence
      };
    });

    this.#strictWriteQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async #ensureLoaded() {
    if (this.#loaded) {
      return;
    }

    if (!this.#loadPromise) {
      this.#loadPromise = this.#loadFromDisk();
    }

    await this.#loadPromise;
  }

  async #loadFromDisk() {
    try {
      const raw = await readFile(this.#filePath, "utf8");
      const parsed = tryParseJson(raw);

      if (!parsed || !isStoreSnapshot(parsed)) {
        await this.#recoverFromCorruptStore("corrupt_store_recovered");
        return;
      }

      const records = new Map();
      let needsPolicyRewrite = false;
      for (const entry of parsed.jobs) {
        const resolved = deserializePersistedRecord(entry, {
          encryptionKey: this.#encryptionKey,
          decryptionKeys: this.#decryptionKeys
        });
        if (!resolved.record) {
          continue;
        }
        if (resolved.needsPolicyRewrite) {
          needsPolicyRewrite = true;
        }

        records.set(recordKey(resolved.record.orgId, resolved.record.job.id), resolved.record);
      }

      this.#records = records;
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });

      if (needsPolicyRewrite) {
        await this.#persist();
      }
    } catch (error) {
      if (error && error.code === "ENOENT") {
        this.#records.clear();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "new_store"
        });
        return;
      }

      this.#records.clear();
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: false,
        reason: "snapshot_file_read_failed",
        detail: formatFilesystemErrorDetail(error)
      });
    } finally {
      this.#loaded = true;
      this.#loadPromise = null;
    }
  }

  async #recoverFromCorruptStore(reason) {
    this.#records.clear();
    const recovered = await quarantineCorruptStoreFile(this.#filePath);
    this.#lastPersistence = createPersistenceStatus({
      attempted: true,
      persisted: false,
      reason: recovered ? reason : "corrupt_store_unrecoverable"
    });
  }

  async #persist(records) {
    const sourceRecords = records instanceof Map ? records : this.#records;
    const payload = {
      version: 1,
      jobs: Array.from(sourceRecords.values(), (record) =>
        serializeRecordForPersistence(record, this.#encryptionKey)
      )
    };

    this.#writeQueue = this.#writeQueue.then(async () => {
      const temporaryPath = buildTemporaryStorePath(this.#filePath);
      try {
        await mkdir(dirname(this.#filePath), { recursive: true });
        const targetFileMode = await readStoreFileMode(this.#filePath);
        await writeFile(temporaryPath, JSON.stringify(payload, null, 2), {
          encoding: "utf8",
          mode: targetFileMode
        });
        await rename(temporaryPath, this.#filePath);

        return createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "durable"
        });
      } catch (error) {
        try {
          await unlink(temporaryPath);
        } catch {
          // Ignore cleanup failures; primary write error is already tracked.
        }
        return createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed",
          detail: formatFilesystemErrorDetail(error)
        });
      }
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return clone(status);
  }

  #splitRecordsByOrg(orgId) {
    const remainingRecords = new Map();
    const deletedJobs = [];

    for (const [key, record] of this.#records.entries()) {
      if (record.orgId === orgId) {
        deletedJobs.push(record.job);
        continue;
      }

      remainingRecords.set(key, record);
    }

    return {
      remainingRecords,
      deletedJobs
    };
  }
}

function parseJobId(pathname) {
  const match = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
  if (!match) {
    return null;
  }
  return decodeRouteParam(match[1]);
}

function readPort(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_PORT;
  }
  return Math.floor(parsed);
}

function readRequestBodyLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 100_000 || parsed > 50_000_000) {
    return 12_000_000;
  }

  return Math.floor(parsed);
}

function readMediaUploadLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 50_000 || parsed > 25_000_000) {
    return 8_000_000;
  }

  return Math.floor(parsed);
}

function readBooleanFlag(value) {
  if (typeof value !== "string") {
    return false;
  }

  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function readSessionDurationMs(value, defaultSeconds, { min, max }) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return defaultSeconds * 1_000;
  }

  const rounded = Math.floor(parsed);
  if (rounded < min || rounded > max) {
    return defaultSeconds * 1_000;
  }

  return rounded * 1_000;
}

function readDurationMs(value, fallbackMs, { min, max }) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallbackMs;
  }

  const rounded = Math.floor(parsed);
  if (rounded < min || rounded > max) {
    return fallbackMs;
  }

  return rounded;
}

function readStorageMode(value) {
  if (typeof value !== "string") {
    return "snapshot";
  }

  const normalized = value.trim().toLowerCase();
  return normalized === "journal" ? "journal" : "snapshot";
}

function readStorageCompactionLimit(value, fallback, { min, max }) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  const rounded = Math.floor(parsed);
  if (rounded < min || rounded > max) {
    return fallback;
  }

  return rounded;
}

function readTranscriptPersistenceMode(value) {
  if (typeof value !== "string") {
    return "scrubbed";
  }

  const normalized = value.trim().toLowerCase();
  return normalized === "store" ? "store" : "scrubbed";
}

function hydratePersistedJob(rawJob, { encryptionKey, decryptionKeys, orgId, jobId }) {
  const job = rawJob && typeof rawJob === "object" ? clone(rawJob) : {};
  const encryptedFallback = {};
  let needsEncryptionRewrite = false;

  for (const fieldPath of SENSITIVE_JOB_FIELDS) {
    const currentValue = readSensitiveField(job, fieldPath);
    if (typeof currentValue !== "string") {
      continue;
    }

    const decrypted = decryptSensitiveFieldValue(currentValue, {
      encryptionKey,
      decryptionKeys,
      aad: buildSensitiveFieldAad({ orgId, jobId, fieldPath })
    });
    writeSensitiveField(job, fieldPath, decrypted.value);

    if (decrypted.encryptedSourceValue) {
      encryptedFallback[fieldPath] = decrypted.encryptedSourceValue;
    }
    if (decrypted.needsEncryptionRewrite) {
      needsEncryptionRewrite = true;
    }
  }

  return {
    job,
    needsEncryptionRewrite,
    encryptedFallback: Object.keys(encryptedFallback).length > 0 ? encryptedFallback : null
  };
}

function deserializePersistedRecord(entry, { encryptionKey, decryptionKeys }) {
  if (!entry || typeof entry !== "object") {
    return {
      record: null,
      needsPolicyRewrite: false
    };
  }

  const hydrated = hydratePersistedJob(entry.job, {
    encryptionKey,
    decryptionKeys,
    orgId: sanitizeOrgId(entry.orgId),
    jobId: sanitizeString(entry?.job?.id, 128) || ""
  });
  const orgId = sanitizeOrgId(entry.orgId);
  const sourceTranscript = sanitizeString(hydrated.job?.rawTranscript, 16_000) || "";
  const job = normalizeJob(hydrated.job);
  if (!orgId || !job) {
    return {
      record: null,
      needsPolicyRewrite: false
    };
  }

  return {
    record: {
      orgId,
      job,
      updatedAt: sanitizeString(entry.updatedAt, 64) || "",
      encryptedFallback: hydrated.encryptedFallback
    },
    needsPolicyRewrite: sourceTranscript !== job.rawTranscript || hydrated.needsEncryptionRewrite
  };
}

function serializeRecordForPersistence(record, encryptionKey) {
  const job = record?.job && typeof record.job === "object" ? clone(record.job) : {};
  const encryptedFallback = record?.encryptedFallback && typeof record.encryptedFallback === "object"
    ? record.encryptedFallback
    : null;

  for (const fieldPath of SENSITIVE_JOB_FIELDS) {
    const currentValue = readSensitiveField(job, fieldPath);
    if (typeof currentValue !== "string") {
      continue;
    }

    if (currentValue.length === 0 && encryptedFallback && typeof encryptedFallback[fieldPath] === "string") {
      writeSensitiveField(job, fieldPath, encryptedFallback[fieldPath]);
      continue;
    }

    const persistedValue = encryptSensitiveFieldValue(currentValue, encryptionKey, {
      aad: buildSensitiveFieldAad({
        orgId: sanitizeOrgId(record?.orgId) || "",
        jobId: sanitizeString(record?.job?.id, 128) || "",
        fieldPath
      })
    });
    writeSensitiveField(job, fieldPath, persistedValue);
  }

  return {
    orgId: sanitizeOrgId(record?.orgId) || "",
    job,
    updatedAt: sanitizeString(record?.updatedAt, 64) || ""
  };
}

function buildSensitiveFieldAad({ orgId, jobId, fieldPath }) {
  const normalizedOrgId = sanitizeOrgId(orgId) || "";
  const normalizedJobId = sanitizeString(jobId, 128) || "";
  const normalizedFieldPath = sanitizeString(fieldPath, 128) || "";
  return Buffer.from(`${normalizedOrgId}\u0000${normalizedJobId}\u0000${normalizedFieldPath}`, "utf8");
}

function readSensitiveField(job, fieldPath) {
  if (!job || typeof job !== "object") {
    return null;
  }

  switch (fieldPath) {
    case "customer.phone":
      return job.customer && typeof job.customer === "object" ? job.customer.phone : null;
    case "customer.address":
      return job.customer && typeof job.customer === "object" ? job.customer.address : null;
    case "customer.email":
      return job.customer && typeof job.customer === "object" ? job.customer.email : null;
    case "rawTranscript":
      return job.rawTranscript;
    case "smsConsent.requestedPhone":
      return job.smsConsent && typeof job.smsConsent === "object" ? job.smsConsent.requestedPhone : null;
    case "smsConsent.approvedByName":
      return job.smsConsent && typeof job.smsConsent === "object" ? job.smsConsent.approvedByName : null;
    case "smsConsent.approvalNote":
      return job.smsConsent && typeof job.smsConsent === "object" ? job.smsConsent.approvalNote : null;
    case "smsConsent.note":
      return job.smsConsent && typeof job.smsConsent === "object" ? job.smsConsent.note : null;
    case "customerSignOff.approvedByName":
      return job.customerSignOff && typeof job.customerSignOff === "object"
        ? job.customerSignOff.approvedByName
        : null;
    case "customerSignOff.approvalNote":
      return job.customerSignOff && typeof job.customerSignOff === "object"
        ? job.customerSignOff.approvalNote
        : null;
    case "customerSignOff.note":
      return job.customerSignOff && typeof job.customerSignOff === "object" ? job.customerSignOff.note : null;
    default:
      return null;
  }
}

function writeSensitiveField(job, fieldPath, value) {
  if (!job || typeof job !== "object") {
    return;
  }

  switch (fieldPath) {
    case "customer.phone":
      if (job.customer && typeof job.customer === "object") {
        job.customer.phone = value;
      }
      break;
    case "customer.address":
      if (job.customer && typeof job.customer === "object") {
        job.customer.address = value;
      }
      break;
    case "customer.email":
      if (job.customer && typeof job.customer === "object") {
        job.customer.email = value;
      }
      break;
    case "rawTranscript":
      job.rawTranscript = value;
      break;
    case "smsConsent.requestedPhone":
      if (job.smsConsent && typeof job.smsConsent === "object") {
        job.smsConsent.requestedPhone = value;
      }
      break;
    case "smsConsent.approvedByName":
      if (job.smsConsent && typeof job.smsConsent === "object") {
        job.smsConsent.approvedByName = value;
      }
      break;
    case "smsConsent.approvalNote":
      if (job.smsConsent && typeof job.smsConsent === "object") {
        job.smsConsent.approvalNote = value;
      }
      break;
    case "smsConsent.note":
      if (job.smsConsent && typeof job.smsConsent === "object") {
        job.smsConsent.note = value;
      }
      break;
    case "customerSignOff.approvedByName":
      if (job.customerSignOff && typeof job.customerSignOff === "object") {
        job.customerSignOff.approvedByName = value;
      }
      break;
    case "customerSignOff.approvalNote":
      if (job.customerSignOff && typeof job.customerSignOff === "object") {
        job.customerSignOff.approvalNote = value;
      }
      break;
    case "customerSignOff.note":
      if (job.customerSignOff && typeof job.customerSignOff === "object") {
        job.customerSignOff.note = value;
      }
      break;
    default:
      break;
  }
}

async function readRawBody(request) {
  const chunks = [];
  let size = 0;
  const limit = requestBodyLimit;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

async function readJsonBody(request) {
  const raw = await readRawBody(request);
  if (raw.length === 0) {
    throw new Error("Request body is required");
  }

  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Error("Request body must be valid JSON");
  }
}

async function readOptionalJsonBody(request) {
  const chunks = [];
  let size = 0;
  const limit = requestBodyLimit;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Request body must be valid JSON");
  }
}

function preserveOmittedServerOwnedJobFields(payload, existingJob) {
  if (!existingJob || typeof existingJob !== "object") {
    return {};
  }

  const hasPayload = payload && typeof payload === "object";
  const preserved = {};
  for (const field of SERVER_OWNED_JOB_FIELDS) {
    // Only fill in a field the client's payload didn't mention at all - an
    // explicit value (e.g. the mobile revision flow deliberately clearing
    // delivery/customerSignOff to resend a job) is still honored.
    if (!hasPayload || !Object.prototype.hasOwnProperty.call(payload, field)) {
      preserved[field] = existingJob[field];
    }
  }

  return preserved;
}

function normalizeJob(rawJob) {
  if (!rawJob || typeof rawJob !== "object") {
    return null;
  }

  const id = sanitizeString(rawJob.id, 128);
  const customer = normalizeCustomer(rawJob.customer);
  const tradeType = sanitizeString(rawJob.tradeType, 128);
  const laborRate = sanitizeMoney(rawJob.laborRate);
  const rawTranscript = applyTranscriptPersistencePolicy(
    sanitizeString(rawJob.rawTranscript, 16_000) || ""
  );
  const photos = normalizePhotos(rawJob.photos);
  const status = sanitizeStatus(rawJob.status);
  const summary = sanitizeString(rawJob.summary, 16_000) || "";
  const lineItems = normalizeLineItems(rawJob.lineItems);
  const recommendedFollowUp = sanitizeString(rawJob.recommendedFollowUp, 16_000) || "";
  const customerMessage = sanitizeString(rawJob.customerMessage, 16_000) || "";
  const scheduledFor = sanitizeScheduleDate(rawJob.scheduledFor);
  const assignedTo = sanitizeString(rawJob.assignedTo, 128) || "";
  const createdAt = sanitizeString(rawJob.createdAt, 64) || new Date().toISOString();
  const customerSignOff = publicCustomerSignOff.normalizeCustomerSignOff(rawJob.customerSignOff);
  const smsConsent = publicSmsConsent.normalizeSmsConsent(rawJob.smsConsent);
  const delivery = normalizeDelivery(rawJob.delivery);
  const deposit = normalizeDepositMetadata(rawJob);

  if (!id || !customer || !tradeType || laborRate === null || !status || !lineItems) {
    return null;
  }

  return {
    id,
    customer,
    tradeType,
    laborRate,
    rawTranscript,
    photos,
    status,
    summary,
    lineItems,
    recommendedFollowUp,
    customerMessage,
    scheduledFor,
    assignedTo,
    createdAt,
    customerSignOff,
    smsConsent,
    delivery,
    ...deposit
  };
}

function normalizeCustomer(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const name = sanitizeString(value.name, 256);
  const phone = sanitizeString(value.phone, 128) || "";
  const address = sanitizeString(value.address, 2_000) || "";
  const email = sanitizeString(value.email, 512) || "";

  if (!name) {
    return null;
  }

  return { name, phone, address, email };
}

function normalizeLineItems(value) {
  if (!Array.isArray(value)) {
    return null;
  }

  const normalized = [];

  for (const item of value) {
    if (!item || typeof item !== "object") {
      return null;
    }

    const description = sanitizeString(item.description, 256);
    const quantity = sanitizeMoney(item.quantity);
    const unitPrice = sanitizeMoney(item.unitPrice);

    if (!description || quantity === null || unitPrice === null || quantity < 0 || unitPrice < 0) {
      return null;
    }

    normalized.push({
      description,
      quantity,
      unitPrice,
      total: roundMoney(quantity * unitPrice)
    });
  }

  return normalized;
}

function normalizePhotos(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const name = sanitizeString(item.name, 256);
    const url = sanitizePhotoUrl(item.url);
    if (!name || !url) {
      continue;
    }

    normalized.push({ name, url });
  }

  return normalized;
}

function sanitizePhotoUrl(value) {
  const url = sanitizeString(value, 2_000);
  if (!url) {
    return null;
  }

  if (isDeviceLocalPhotoUrl(url)) {
    return null;
  }

  if (!/^https?:\/\//i.test(url)) {
    return null;
  }

  return url;
}

function isDeviceLocalPhotoUrl(url) {
  return /^(?:file|content|ph|assets-library|blob):/i.test(url);
}

function normalizeDelivery(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const channel = sanitizeString(value.channel, 64);
  const recipient = sanitizeString(value.recipient, 512);
  const targets = normalizeDeliveryTargets(value.targets);

  const attempts = normalizeDeliveryAttempts(value.attempts);
  const latestAttempt = attempts[attempts.length - 1] || null;
  const latestTarget = targets[targets.length - 1] || null;
  const firstAttemptAt =
    sanitizeString(value.firstAttemptAt, 64) || sanitizeString(attempts[0]?.attemptedAt, 64) || "";
  const lastAttemptAt =
    sanitizeString(value.lastAttemptAt, 64) ||
    sanitizeString(latestAttempt?.attemptedAt, 64) ||
    sanitizeString(latestTarget?.attemptedAt, 64) ||
    "";
  const normalizedChannel =
    channel ||
    summarizeDeliveryChannel(targets) ||
    sanitizeString(latestAttempt?.channel, 64) ||
    "";
  const normalizedRecipient =
    recipient ||
    summarizeDeliveryRecipients(targets) ||
    sanitizeString(latestAttempt?.recipient, 512) ||
    "";
  if (!normalizedChannel || !normalizedRecipient) {
    return null;
  }

  const status =
    sanitizeString(value.status, 64)
    || sanitizeString(latestAttempt?.status, 64)
    || summarizeDeliveryStatus(targets)
    || "sent";
  const provider =
    sanitizeString(value.provider, 64)
    || sanitizeString(latestAttempt?.provider, 64)
    || sanitizeString(latestTarget?.provider, 64)
    || "simulated";
  const providerStatusCode =
    sanitizePositiveInteger(value.providerStatusCode)
    || sanitizePositiveInteger(latestAttempt?.providerStatusCode)
    || sanitizePositiveInteger(latestTarget?.providerStatusCode)
    || null;
  const providerStatus =
    sanitizeString(value.providerStatus, 64)
    || sanitizeString(latestAttempt?.providerStatus, 64)
    || sanitizeString(latestTarget?.providerStatus, 64)
    || (status === "failed" ? "failed" : "sent");
  const providerMessageId =
    sanitizeString(value.providerMessageId, 256)
    || sanitizeString(latestAttempt?.providerMessageId, 256)
    || sanitizeString(latestTarget?.providerMessageId, 256)
    || "";
  const error =
    sanitizeString(value.error, 512)
    || sanitizeString(latestAttempt?.error, 512)
    || sanitizeString(latestTarget?.error, 512)
    || "";
  const lastError =
    sanitizeString(value.lastError, 512)
    || sanitizeString(latestAttempt?.lastError, 512)
    || sanitizeString(latestTarget?.lastError, 512)
    || error;
  const normalizedTargets = targets.length > 0
    ? targets
    : [{
      channel: normalizedChannel,
      recipient: normalizedRecipient,
      status,
      provider,
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error,
      lastError,
      idempotencyKey: sanitizeString(value.idempotencyKey, 256) || "",
      attemptedAt: lastAttemptAt || firstAttemptAt || ""
    }];
  const targetCount = sanitizePositiveInteger(value.targetCount) || normalizedTargets.length || 1;

  return {
    channel: normalizedChannel,
    recipient: normalizedRecipient,
    message: sanitizeString(value.message, 4_000) || "",
    status,
    idempotencyKey: sanitizeString(value.idempotencyKey, 256) || "",
    attemptCount: attempts.length,
    firstAttemptAt,
    lastAttemptAt,
    provider,
    providerStatusCode,
    providerStatus,
    providerMessageId,
    error,
    lastError,
    targetCount,
    targets: normalizedTargets,
    attempts
  };
}

function normalizeDeliveryAttempts(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const idempotencyKey = sanitizeString(item.idempotencyKey, 256);
    const attemptId = sanitizeString(item.attemptId, 256);
    const attemptNumber = sanitizePositiveInteger(item.attemptNumber);
    const attemptedAt = sanitizeString(item.attemptedAt, 64);
    const targets = normalizeDeliveryTargets(item.targets);
    const channel =
      sanitizeString(item.channel, 64)
      || summarizeDeliveryChannel(targets)
      || sanitizeString(targets[0]?.channel, 64);
    const recipient =
      sanitizeString(item.recipient, 512)
      || summarizeDeliveryRecipients(targets)
      || sanitizeString(targets[0]?.recipient, 512);
    const status =
      sanitizeString(item.status, 64)
      || summarizeDeliveryStatus(targets)
      || "sent";

    if (
      !idempotencyKey ||
      !attemptId ||
      attemptNumber === null ||
      !attemptedAt ||
      (!channel && targets.length === 0) ||
      (!recipient && targets.length === 0)
    ) {
      continue;
    }

    normalized.push({
      idempotencyKey,
      attemptId,
      attemptNumber,
      attemptedAt,
      channel,
      recipient,
      message: sanitizeString(item.message, 4_000) || "",
      status,
      provider: sanitizeString(item.provider, 64) || "simulated",
      providerStatusCode: sanitizePositiveInteger(item.providerStatusCode) || null,
      providerStatus: sanitizeString(item.providerStatus, 64) || (status === "failed" ? "failed" : "sent"),
      providerMessageId: sanitizeString(item.providerMessageId, 256) || "",
      error: sanitizeString(item.error, 512) || "",
      lastError: sanitizeString(item.lastError, 512) || sanitizeString(item.error, 512) || "",
      targetCount: sanitizePositiveInteger(item.targetCount) || targets.length || 0,
      targets
    });
  }

  return normalized;
}

function normalizeDeliveryTargets(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const channel = sanitizeString(item.channel, 64);
    const recipient = sanitizeString(item.recipient, 512);
    if (!channel || !recipient) {
      continue;
    }

    const status = sanitizeString(item.status, 64) || "";
    const provider = sanitizeString(item.provider, 64) || "simulated";
    const providerStatusCode = sanitizePositiveInteger(item.providerStatusCode) || null;
    const providerStatus = sanitizeString(item.providerStatus, 64) || (status === "failed" ? "failed" : "sent");
    const providerMessageId = sanitizeString(item.providerMessageId, 256) || "";
    const error = sanitizeString(item.error, 512) || "";
    const lastError = sanitizeString(item.lastError, 512) || error;
    const attemptedAt = sanitizeString(item.attemptedAt, 64) || "";

    normalized.push({
      channel,
      recipient,
      status,
      provider,
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error,
      lastError,
      idempotencyKey: sanitizeString(item.idempotencyKey, 256) || "",
      attemptedAt
    });
  }

  return normalized;
}

function summarizeDeliveryChannel(targets) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return "";
  }

  if (targets.length === 1) {
    return sanitizeString(targets[0]?.channel, 64);
  }

  return "multi";
}

function summarizeDeliveryRecipients(targets) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return "";
  }

  return targets
    .map((target) => sanitizeString(target?.recipient, 512))
    .filter(Boolean)
    .join(", ");
}

function summarizeDeliveryStatus(targets) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return "";
  }

  const sentCount = targets.filter((target) => sanitizeString(target?.status, 64) === "sent").length;
  if (sentCount === targets.length) {
    return "sent";
  }

  if (sentCount === 0) {
    return "failed";
  }

  return "partial";
}

function sanitizeScheduleDate(value) {
  const text = sanitizeString(value, 32);
  if (!text) {
    return "";
  }

  const lower = text.toLowerCase();
  if (lower === "today") {
    return formatLocalDateKey(new Date());
  }

  if (lower === "tomorrow") {
    return formatLocalDateKey(addDays(new Date(), 1));
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    return "";
  }

  return formatLocalDateKey(new Date(parsed));
}

function formatLocalDateKey(date) {
  const source = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(source.getTime())) {
    return "";
  }

  const year = source.getFullYear();
  const month = String(source.getMonth() + 1).padStart(2, "0");
  const day = String(source.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDays(date, days) {
  const source = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(source.getTime())) {
    return new Date();
  }

  return new Date(source.getFullYear(), source.getMonth(), source.getDate() + days);
}

// `Host` (and, behind a proxy, `X-Forwarded-Proto`) are attacker-controlled on
// any direct request -- nothing upstream of this process validates them.
// Blindly trusting them here let a caller who could set those headers steer
// the customer-facing sign-off/consent links (and the `api=` parameter those
// links embed) to an arbitrary origin, stealing the sign-off token and the
// consent flow along with it. Only a host that looks like a direct loopback
// connection (the shape every current deployment and test harness uses) is
// trusted by default; a real reverse-proxy deployment must explicitly
// allowlist its public host(s) via TRADEFLOW_BACKEND_TRUSTED_REQUEST_HOSTS.
const LOOPBACK_REQUEST_HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i;

function parseTrustedRequestHosts(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return new Set();
  }

  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
  );
}

function isTrustedRequestHost(host) {
  if (!host) {
    return false;
  }

  if (trustedRequestHosts.size > 0) {
    return trustedRequestHosts.has(host);
  }

  return LOOPBACK_REQUEST_HOST_PATTERN.test(host);
}

function resolveRequestOrigin(request) {
  const rawHost = sanitizeString(request.headers?.host, 512) || "";
  const normalizedHost = rawHost.toLowerCase();
  const forwardedProto = sanitizeString(request.headers?.["x-forwarded-proto"], 32);
  const protocol = (
    sanitizeString(forwardedProto?.split(",")[0], 16)
    || (request.socket?.encrypted ? "https" : "http")
  ).toLowerCase();

  if (isTrustedRequestHost(normalizedHost)) {
    return `${protocol}://${rawHost || "localhost"}`;
  }

  // Untrusted Host/X-Forwarded-Proto: fall back to a configured trusted host
  // (or localhost) rather than reflecting the attacker-controlled value.
  const fallbackHost = trustedRequestHosts.size > 0 ? [...trustedRequestHosts][0] : "localhost";
  return `https://${fallbackHost}`;
}

function sanitizeStatus(value) {
  if (typeof value !== "string") {
    return null;
  }
  return ALLOWED_STATUS.has(value) ? value : null;
}

// Field-service estimates are never realistically this large; anything
// beyond this is almost certainly bad input (a stray exponent, a unit
// mixup) rather than a real labor rate or line-item price, and letting it
// through would flow unbounded into persisted records and outbound SMS/
// email bodies.
const MAX_MONEY_VALUE = 10_000_000;

function sanitizeMoney(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || Math.abs(number) > MAX_MONEY_VALUE) {
    return null;
  }

  return roundMoney(number);
}

// Returns null (not 0) for non-positive input. Callers that treat
// `targetCount` as "how many delivery targets did we intend to reach" rely
// on this: an explicit 0/negative count is not meaningful data, so it falls
// through to a real count derived from the actual targets array (or 1)
// rather than persisting a bogus zero.
function sanitizePositiveInteger(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }

  const rounded = Math.floor(number);
  return rounded > 0 ? rounded : null;
}

function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

function toFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function sanitizeOrgId(value) {
  return sanitizeString(value, 128);
}

function applyTranscriptPersistencePolicy(rawTranscript) {
  return transcriptPersistenceMode === "store" ? rawTranscript : "";
}


function readProviderRateLimit(value, fallback, { min, max } = {}) {
  const parsed = Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  if (Number.isFinite(min) && parsed < min) {
    return min;
  }
  if (Number.isFinite(max) && parsed > max) {
    return max;
  }

  return parsed;
}

const PUBLIC_UNAUTHENTICATED_ROUTE_PATTERN = /^\/api\/(customer-signoffs(\/approve)?|public\/customer-signoffs\/[^/]+(\/approve)?|sms-consents(\/public|\/approve)?|billing\/(pricing|signup(\/(start|confirm|claim))?|onboard|webhook))$/;

function isPublicUnauthenticatedRoute(pathname) {
  return PUBLIC_UNAUTHENTICATED_ROUTE_PATTERN.test(sanitizeString(pathname, 2_000) || "");
}

function isHealthRoute(pathname) {
  return pathname === "/health" || pathname === "/health/ready";
}

function resolvePublicRateLimitClientKey(request) {
  // Caddy's reverse_proxy appends the connecting client to X-Forwarded-For.
  // The last hop is the address the proxy added. The left-most value is
  // whatever the caller supplied and is not a client identity.
  const forwarded = sanitizeString(request.headers?.["x-forwarded-for"], 512) || "";
  const appended = proxyAppendedClientAddress(forwarded);
  if (appended) {
    return appended;
  }
  return sanitizeString(request.socket?.remoteAddress, 128) || "unknown";
}

function proxyAppendedClientAddress(forwarded) {
  const hops = String(forwarded || "")
    .split(",")
    .map((hop) => sanitizeString(hop, 128) || "")
    .filter(Boolean);
  return hops.length > 0 ? hops[hops.length - 1] : "";
}

function createProviderRequestLimiter({ maxRequests, windowMs }) {
  const buckets = new Map();

  return {
    allow({ orgId, capability }) {
      const normalizedOrg = sanitizeString(orgId, 128) || "unknown";
      const normalizedCapability = sanitizeString(capability, 64) || "provider";
      const now = Date.now();
      const key = `${normalizedOrg}:${normalizedCapability}`;
      const existing = buckets.get(key);

      if (!existing || now >= existing.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }

      if (existing.count >= maxRequests) {
        return false;
      }

      existing.count += 1;
      return true;
    }
  };
}

function isValidStatusTransition(previousStatus, nextStatus) {
  if (previousStatus === nextStatus) {
    return true;
  }

  if (ESTIMATE_REVISION_STATUS_TRANSITIONS.has(`${previousStatus}->${nextStatus}`)) {
    return true;
  }

  if (OPERATIONAL_STATUS_TRANSITIONS.has(`${previousStatus}->${nextStatus}`)) {
    return true;
  }

  const previousIndex = STATUS_SEQUENCE.indexOf(previousStatus);
  const nextIndex = STATUS_SEQUENCE.indexOf(nextStatus);

  if (previousIndex === -1 || nextIndex === -1) {
    return false;
  }

  return nextIndex === previousIndex + 1;
}

function createPersistenceStatus({ attempted, persisted, reason, detail }) {
  const status = {
    attempted: Boolean(attempted),
    persisted: Boolean(persisted),
    degraded: !persisted,
    reason: sanitizeString(reason, 128) || "unknown",
    updatedAt: new Date().toISOString()
  };

  const sanitizedDetail = sanitizeString(detail, 128);
  if (sanitizedDetail) {
    status.detail = sanitizedDetail;
  }

  return status;
}

function recordKey(orgId, id) {
  return JSON.stringify([orgId, id]);
}

function tryParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStoreSnapshot(value) {
  return Boolean(value && typeof value === "object" && Array.isArray(value.jobs));
}

function buildTemporaryStorePath(filePath) {
  return `${filePath}.tmp-${process.pid}-${Date.now()}`;
}

async function readStoreFileMode(filePath) {
  try {
    const existing = await stat(filePath);
    return existing.mode & 0o777;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return 0o600;
    }
    throw error;
  }
}

function buildCorruptStoreBackupPath(filePath) {
  return `${filePath}.corrupt-${Date.now()}`;
}

async function quarantineCorruptStoreFile(filePath) {
  const backupPath = buildCorruptStoreBackupPath(filePath);

  try {
    await rename(filePath, backupPath);
    return true;
  } catch {
    return false;
  }
}

function redactDeliveryReadinessForPublicHealth(deliveryReadiness) {
  // /health and /health/ready are unauthenticated. Naming exactly which secret env
  // vars are unset (e.g. TRADEFLOW_EMAIL_RESEND_API_KEY) hands an anonymous caller a
  // configuration map of the deployment — replace the names with a count.
  if (!deliveryReadiness || typeof deliveryReadiness !== "object") {
    return deliveryReadiness;
  }

  const redactChannel = (channel) => {
    if (!channel || typeof channel !== "object") {
      return channel;
    }

    const missingCount = Array.isArray(channel.missing) ? channel.missing.length : 0;
    const { missing, ...rest } = channel;
    return { ...rest, missingCount };
  };

  return {
    ...deliveryReadiness,
    sms: redactChannel(deliveryReadiness.sms),
    email: redactChannel(deliveryReadiness.email)
  };
}

function setCorsHeaders(response, pathname = "") {
  if (pathname === "/metrics") {
    return;
  }

  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE, OPTIONS");
  response.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-tradeflow-org, Idempotency-Key, x-request-id, x-correlation-id, x-tradeflow-request-id, x-tradeflow-client-request-id"
  );
  response.setHeader(
    "Access-Control-Expose-Headers",
    "x-tradeflow-request-id, x-tradeflow-client-request-id"
  );
}

function formatFilesystemErrorDetail(error) {
  if (!error || typeof error !== "object") {
    return "";
  }

  const code = sanitizeString(error.code, 48);
  const syscall = sanitizeString(error.syscall, 48);
  const parts = [code, syscall]
    .filter(Boolean)
    .map((part) => part.replace(/[^a-z0-9_:-]/gi, "").slice(0, 48));

  return parts.join(":").slice(0, 128);
}

async function serveStaticFile(response, { path, contentType }) {
  const content = await readFile(path);
  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(content);
}

function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(payload));
}

async function handlePublicSmsConsentIssueRequest(response, { requestOrigin } = {}) {
  if (!publicSmsConsentOrgId) {
    writeJson(response, 503, {
      error: "Public SMS consent org is not configured"
    });
    return;
  }

  const issue = publicSmsConsent.createSmsConsentIssue({
    requestOrigin: sanitizeString(requestOrigin, 2_000) || "http://localhost",
    channel: "sms"
  });
  const issuedAt = issue.issuedAt;
  const issueRecord = {
    tokenHash: issue.tokenHash,
    orgId: publicSmsConsentOrgId,
    status: "requested",
    issuedAt,
    requestedAt: issuedAt,
    expiresAt: issue.expiresAt,
    approvedAt: "",
    approvedByName: "",
    approvalNote: "",
    note: "",
    reference: "",
    source: "public_page",
    deliveryChannel: "sms",
    requestedPhone: "",
    updatedAt: issuedAt
  };

  const registryResult = await smsConsentRegistry.upsertIssue(publicSmsConsentOrgId, issueRecord);
  if (!registryResult.ok) {
    writeJson(response, registryResult.status, {
      error: registryResult.error,
      persistence: registryResult.persistence
    });
    return;
  }

  writeJson(response, 200, {
    token: issue.token,
    smsConsent: publicSmsConsent.buildPublicSmsConsentView(issueRecord),
    persistence: registryResult.persistence
  });
}

async function handlePublicSmsConsentLookupRequest(response, { token } = {}) {
  const tokenHash = publicSmsConsent.hashSmsConsentToken(token);
  const lookupResult = await getStore().findBySmsConsentTokenHash(tokenHash);
  const smsConsent = publicSmsConsent.normalizeSmsConsent(lookupResult.job?.smsConsent);

  const now = new Date().toISOString();
  if (lookupResult.job && smsConsent) {
    const viewedSmsConsent = smsConsent.status === "approved" || smsConsent.viewedAt
      ? smsConsent
      : {
          ...smsConsent,
          viewedAt: now,
          updatedAt: now
        };

    if (publicSmsConsent.isSmsConsentExpired(viewedSmsConsent) && viewedSmsConsent.status !== "approved") {
      writeJson(response, 410, {
        error: "SMS consent link expired",
        smsConsent: publicSmsConsent.buildPublicSmsConsentView(viewedSmsConsent)
      });
      return;
    }

    writeJson(response, 200, {
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(viewedSmsConsent)
    });
    return;
  }

  const registryLookup = await smsConsentRegistry.findByTokenHash(tokenHash);
  const registryConsent = registryLookup.approval;
  if (!registryConsent) {
    writeJson(response, 404, { error: "SMS consent not found" });
    return;
  }

  const viewedSmsConsent = registryConsent.status === "approved" || registryConsent.viewedAt
    ? registryConsent
    : {
        ...registryConsent,
        viewedAt: now,
        updatedAt: now
      };

  if (publicSmsConsent.isSmsConsentExpired(viewedSmsConsent) && viewedSmsConsent.status !== "approved") {
    writeJson(response, 410, {
      error: "SMS consent link expired",
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(viewedSmsConsent)
    });
    return;
  }

  writeJson(response, 200, {
    smsConsent: publicSmsConsent.buildPublicSmsConsentView(viewedSmsConsent)
  });
}

async function handlePublicSmsConsentApprovalRequest(request, response, { token, requestOrigin, requestContext } = {}) {
  let payload;
  try {
    payload = await readOptionalJsonBody(request);
  } catch (error) {
    writeJson(response, 400, { error: error.message });
    return;
  }

  const tokenHash = publicSmsConsent.hashSmsConsentToken(token);
  const lookupResult = await getStore().findBySmsConsentTokenHash(tokenHash);
  const jobSmsConsent = publicSmsConsent.normalizeSmsConsent(lookupResult.job?.smsConsent);
  const registryLookup = await smsConsentRegistry.findByTokenHash(tokenHash);
  const registrySmsConsent = registryLookup.approval;
  const activeConsent = lookupResult.job && jobSmsConsent ? jobSmsConsent : registrySmsConsent;

  if (!activeConsent) {
    writeJson(response, 404, { error: "SMS consent not found" });
    return;
  }

  if (activeConsent.status === "approved") {
    writeJson(response, 409, {
      error: "SMS consent already approved",
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(activeConsent),
      delivery: lookupResult.job
        ? (typeof normalizeDelivery === "function" ? normalizeDelivery(lookupResult.job.delivery) : lookupResult.job.delivery || null)
        : null
    });
    return;
  }

  if (publicSmsConsent.isSmsConsentExpired(activeConsent)) {
    writeJson(response, 410, {
      error: "SMS consent link expired",
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(activeConsent)
    });
    return;
  }

  const now = new Date().toISOString();
  const approvedByName =
    sanitizeString(payload?.approvedByName, 128)
    || sanitizeString(payload?.name, 128)
    || sanitizeString(lookupResult.job?.customer?.name, 128)
    || sanitizeString(activeConsent.approvedByName, 128)
    || "Customer";
  const approvalNote = sanitizeString(payload?.approvalNote, 2_000) || sanitizeString(payload?.note, 2_000) || "";
  // The phone that was actually texted the consent link (or the job's own
  // on-file customer phone) always wins over anything the caller submits in
  // the approval body. Only a brand-new, not-yet-linked public opt-in
  // session (no phone recorded yet) falls back to the submitted number.
  // Otherwise, the token holder could redirect the estimate SMS to any
  // number they choose.
  const requestedPhone =
    sanitizeString(activeConsent.requestedPhone, 128)
    || sanitizeString(lookupResult.job?.customer?.phone, 128)
    || sanitizeString(payload?.mobile, 128)
    || sanitizeString(payload?.phone, 128)
    || "";
  if (!requestedPhone) {
    writeJson(response, 422, { error: "SMS consent approval requires a mobile phone number" });
    return;
  }

  const nextSmsConsent = {
    ...activeConsent,
    status: "approved",
    requestedAt: activeConsent.requestedAt || activeConsent.issuedAt || now,
    approvedAt: now,
    approvedByName,
    approvalNote,
    note: approvalNote,
    updatedAt: now,
    requestedPhone
  };

  const consentRegistryResult = await smsConsentRegistry.upsertApproval(
    lookupResult.job ? lookupResult.orgId : activeConsent.orgId,
    {
      tokenHash,
      requestedPhone,
      approvedAt: now,
      approvedByName,
      approvalNote,
      note: approvalNote,
      source: lookupResult.job ? "job_link" : "public_page",
      deliveryChannel: "sms",
      reference: sanitizeString(payload?.reference, 80) || "",
      issuedAt: activeConsent.issuedAt || now,
      requestedAt: activeConsent.requestedAt || activeConsent.issuedAt || now,
      expiresAt: activeConsent.expiresAt || ""
    }
  );

  if (!consentRegistryResult.ok) {
    writeJson(response, consentRegistryResult.status, {
      error: consentRegistryResult.error,
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent),
      persistence: consentRegistryResult.persistence
    });
    return;
  }

  if (!lookupResult.job) {
    writeJson(response, 200, {
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent),
      delivery: null,
      persistence: consentRegistryResult.persistence
    });
    return;
  }

  const customerSignOffIssue = publicCustomerSignOff.createCustomerSignOffIssue({
    requestOrigin: sanitizeString(requestOrigin, 2_000) || resolveRequestOrigin(request),
    channel: "sms"
  });
  const nextCustomerSignOff = publicCustomerSignOff.createCustomerSignOffRecord({
    tokenHash: customerSignOffIssue.tokenHash,
    issuedAt: customerSignOffIssue.issuedAt,
    expiresAt: customerSignOffIssue.expiresAt,
    deliveryChannel: "sms"
  });
  const deliveryJob = {
    ...lookupResult.job,
    smsConsent: nextSmsConsent,
    customerSignOff: {
      ...nextCustomerSignOff,
      signOffUrl: customerSignOffIssue.signOffUrl
    }
  };
  const deliveredMessage = buildDeliveryMessagePreview({
    channel: "sms",
    message: "",
    job: deliveryJob,
    customerSignOffUrl: customerSignOffIssue.signOffUrl
  });
  const idempotencyKey = buildSmsConsentApprovalIdempotencyKey({
    tokenHash,
    requestedPhone
  });
  const sendResult = await deliveryPipeline.send({
    channel: "sms",
    recipient: requestedPhone,
    message: "",
    job: deliveryJob,
    idempotencyKey,
    customerSignOffUrl: customerSignOffIssue.signOffUrl
  });
  const delivery = buildSmsDeliveryRecord({
    jobId: lookupResult.job.id,
    recipient: requestedPhone,
    providerResult: sendResult,
    idempotencyKey,
    attemptedAt: now,
    message: deliveredMessage
  });
  const saveResult = await getStore().upsert(lookupResult.orgId, {
    ...lookupResult.job,
    smsConsent: nextSmsConsent,
    customerSignOff: nextCustomerSignOff,
    delivery
  });

  if (!saveResult.ok) {
    writeJson(response, saveResult.status, {
      error: saveResult.error,
      smsConsent: publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent),
      delivery,
      customerSignOff: {
        ...nextCustomerSignOff,
        signOffUrl: customerSignOffIssue.signOffUrl
      },
      persistence: saveResult.persistence
    });
    return;
  }

  const responseJob = {
    ...saveResult.job,
    customerSignOff: {
      ...(saveResult.job.customerSignOff || {}),
      signOffUrl: customerSignOffIssue.signOffUrl
    }
  };

  writeJson(response, sendResult.ok ? 200 : 502, {
    job: responseJob,
    delivery: typeof normalizeDelivery === "function" ? normalizeDelivery(saveResult.job.delivery || delivery) : saveResult.job.delivery || delivery,
    smsConsent: publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent),
    customerSignOff: responseJob.customerSignOff,
    persistence: saveResult.persistence
  });
}

function buildSmsDeliveryRecord({
  jobId,
  recipient,
  providerResult,
  idempotencyKey,
  attemptedAt,
  message
} = {}) {
  const ok = Boolean(providerResult?.ok);
  const status = ok ? "sent" : "failed";
  const providerStatusCode = sanitizePositiveInteger(providerResult?.statusCode) || (ok ? 200 : 502);
  const providerStatus = sanitizeString(providerResult?.providerStatus, 64) || (ok ? "sent" : "failed");
  const providerMessageId = sanitizeString(providerResult?.providerMessageId, 256) || "";
  const error = ok ? "" : sanitizeString(providerResult?.error, 512) || "Delivery send failed";
  const attemptId = createDeliveryAttemptId(jobId, idempotencyKey);
  const normalizedAttemptedAt = sanitizeString(attemptedAt, 64) || new Date().toISOString();

  return {
    channel: "sms",
    recipient: sanitizeString(recipient, 512) || "",
    message: sanitizeString(message, 4_000) || "",
    status,
    idempotencyKey: sanitizeString(idempotencyKey, 256) || "",
    attemptCount: 1,
    firstAttemptAt: normalizedAttemptedAt,
    lastAttemptAt: normalizedAttemptedAt,
    provider: sanitizeString(providerResult?.provider, 64) || "simulated",
    providerStatusCode,
    providerStatus,
    providerMessageId,
    error,
    lastError: error,
    targetCount: 1,
    targets: [
      {
        channel: "sms",
        recipient: sanitizeString(recipient, 512) || "",
        status,
        provider: sanitizeString(providerResult?.provider, 64) || "simulated",
        providerStatusCode,
        providerStatus,
        providerMessageId,
        error,
        lastError: error,
        idempotencyKey: sanitizeString(idempotencyKey, 256) || "",
        attemptedAt: normalizedAttemptedAt
      }
    ],
    attempts: [
      {
        idempotencyKey: sanitizeString(idempotencyKey, 256) || "",
        attemptId,
        attemptNumber: 1,
        attemptedAt: normalizedAttemptedAt,
        channel: "sms",
        recipient: sanitizeString(recipient, 512) || "",
        message: sanitizeString(message, 4_000) || "",
        status,
        provider: sanitizeString(providerResult?.provider, 64) || "simulated",
        providerStatusCode,
        providerStatus,
        providerMessageId,
        error,
        lastError: error,
        targetCount: 1,
        targets: [
          {
            channel: "sms",
            recipient: sanitizeString(recipient, 512) || "",
            status,
            provider: sanitizeString(providerResult?.provider, 64) || "simulated",
            providerStatusCode,
            providerStatus,
            providerMessageId,
            error,
            lastError: error,
            idempotencyKey: sanitizeString(idempotencyKey, 256) || "",
            attemptedAt: normalizedAttemptedAt
          }
        ]
      }
    ]
  };
}

function buildSmsConsentApprovalIdempotencyKey({ tokenHash, requestedPhone } = {}) {
  return createHash("sha256")
    .update(`${sanitizeString(tokenHash, 128) || ""}|${sanitizeString(requestedPhone, 128) || ""}|sms-consent-approval`, "utf8")
    .digest("hex")
    .slice(0, 48);
}

function createDeliveryAttemptId(jobId, idempotencyKey) {
  return createHash("sha256")
    .update(`${sanitizeString(jobId, 128) || ""}:${sanitizeString(idempotencyKey, 256) || ""}`, "utf8")
    .digest("hex")
    .slice(0, 24);
}

