import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

const LOG_LEVEL_WEIGHTS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
});
const UNKNOWN_ROUTE_PATTERN = "/_unknown";
const KNOWN_ROUTE_PATTERNS = new Set([
  "/health",
  "/health/ready",
  "/metrics",
  "/api/jobs",
  "/api/providers/transcribe",
  "/api/providers/extract",
  "/api/media",
  "/api/media/:orgId/:file",
  "/api/jobs/:id/send",
  "/api/jobs/:id/deposit",
  "/api/jobs/:id/deposit/status",
  "/api/jobs/:id",
  "/api/billing",
  "/api/billing/checkout",
  "/api/billing/portal",
  "/api/billing/signup",
  "/api/billing/signup/start",
  "/api/billing/signup/confirm",
  "/api/billing/pricing",
  "/api/billing/webhook",
  "/api/billing/onboard",
  "/api/auth",
  "/api/orgs/data",
  "/api/customer-signoffs",
  "/api/sms-consents",
  "/signoff",
  "/sms-consent",
  "/pricing",
  "/signup",
  UNKNOWN_ROUTE_PATTERN
]);
const SENSITIVE_LOG_FIELD_KEY_PATTERN = /(transcript|customer|message|auth|authorization|body|token|secret|password)/i;
const LOG_EVENT_FIELD_ALLOWLIST = Object.freeze({
  backend_startup: Object.freeze([
    "port",
    "baseUrl",
    "dataFile",
    "storageMode",
    "storageLogFile"
  ]),
  http_request: Object.freeze([
    "requestId",
    "requestIdSource",
    "clientRequestId",
    "method",
    "route",
    "path",
    "orgId",
    "statusCode",
    "durationMs"
  ]),
  http_unhandled_error: Object.freeze([
    "requestId",
    "method",
    "route",
    "path",
    "orgId",
    "statusCode",
    "error"
  ]),
  http_client_error: Object.freeze([
    "requestId",
    "method",
    "route",
    "path",
    "orgId",
    "statusCode",
    "error"
  ]),
  provider_transcription_failed: Object.freeze([
    "requestId",
    "orgId",
    "reason",
    "statusCode"
  ]),
  provider_extraction_failed: Object.freeze([
    "requestId",
    "orgId",
    "reason",
    "statusCode"
  ]),
  send_delivery_persist_failed: Object.freeze([
    "requestId",
    "orgId",
    "jobId",
    "reason",
    "statusCode"
  ]),
  public_route_rate_limited: Object.freeze([
    "requestId",
    "method",
    "route",
    "path"
  ]),
  api_route_rate_limited: Object.freeze([
    "requestId",
    "method",
    "route",
    "path"
  ])
});

export function createBackendObservability({
  serviceName = "tradeflow-backend",
  logLevel = "info",
  now = () => new Date().toISOString(),
  emitLog = defaultEmitLog
} = {}) {
  const level = resolveLogLevel(logLevel);
  const startedAt = now();

  const httpByRoute = new Map();
  const providerByCapability = {
    transcription: createProviderMetricsBucket(),
    extraction: createProviderMetricsBucket()
  };

  const send = {
    total: 0,
    success: 0,
    failure: 0,
    replayed: 0
  };

  function log(eventLevel, eventName, fields = {}) {
    if (!shouldLog(level, eventLevel)) {
      return;
    }

    const safeFields = buildSafeLogFields(eventName, fields);
    const payload = {
      ts: now(),
      level: eventLevel,
      service: serviceName,
      event: eventName,
      ...safeFields
    };

    const serialized = JSON.stringify(payload);
    emitLog(eventLevel, serialized);
  }

  function createRequestContext(request, { route = "unknown", path = "/" } = {}) {
    const clientRequestIdHeader = firstHeaderValue(request.headers["x-request-id"])
      || firstHeaderValue(request.headers["x-correlation-id"])
      || firstHeaderValue(request.headers["x-tradeflow-request-id"]);
    const clientRequestId = sanitizeRequestId(clientRequestIdHeader) || "";
    const requestId = randomUUID();
    const requestIdSource = clientRequestId ? "client" : "server";
    const method = sanitizeMethod(request.method);
    const orgId = sanitizeOrgId(firstHeaderValue(request.headers["x-tradeflow-org"])) || "";
    const normalizedRoute = normalizeRoutePattern(route);

    return {
      requestId,
      clientRequestId,
      requestIdSource,
      method,
      route: normalizedRoute,
      path,
      orgId
    };
  }

  function startTimer() {
    return performance.now();
  }

  function elapsedMs(startTime) {
    return Number((performance.now() - startTime).toFixed(3));
  }

  function recordHttpRequest({
    requestContext,
    route,
    statusCode,
    durationMs
  }) {
    const resolvedStatusCode = toFiniteNumber(statusCode, 500);
    const normalizedDuration = toFiniteNumber(durationMs, 0);
    const method = requestContext?.method || "UNKNOWN";
    const normalizedRoute = normalizeRoutePattern(route || requestContext?.route);
    const routeKey = `${method} ${normalizedRoute}`;

    const bucket = ensureHttpBucket(httpByRoute, routeKey);
    bucket.total += 1;
    bucket.durationMs.total += normalizedDuration;
    bucket.durationMs.max = Math.max(bucket.durationMs.max, normalizedDuration);
    bucket.statusCounts[String(resolvedStatusCode)] =
      (bucket.statusCounts[String(resolvedStatusCode)] || 0) + 1;

    const logLevelForRequest = resolvedStatusCode >= 500
      ? "error"
      : resolvedStatusCode >= 400
        ? "warn"
        : "info";

    log(logLevelForRequest, "http_request", {
      requestId: requestContext?.requestId || "",
      requestIdSource: requestContext?.requestIdSource || "server",
      clientRequestId: requestContext?.clientRequestId || "",
      method,
      route: normalizedRoute,
      path: requestContext?.path || "",
      orgId: requestContext?.orgId || "",
      statusCode: resolvedStatusCode,
      durationMs: normalizedDuration
    });
  }

  function recordProviderCall({
    capability,
    usedFallback,
    success,
    reason,
    source,
    durationMs
  }) {
    const bucket = providerByCapability[capability];
    if (!bucket) {
      return;
    }

    const normalizedDuration = toFiniteNumber(durationMs, 0);
    bucket.total += 1;
    bucket.durationMs.total += normalizedDuration;
    bucket.durationMs.max = Math.max(bucket.durationMs.max, normalizedDuration);
    if (success) {
      bucket.success += 1;
    } else {
      bucket.failure += 1;
    }
    if (usedFallback) {
      bucket.fallback += 1;
    }

    const sourceKey = sanitizeMetricKey(source, "unknown");
    bucket.sources[sourceKey] = (bucket.sources[sourceKey] || 0) + 1;

    const reasonKey = sanitizeMetricKey(reason, "none");
    bucket.reasons[reasonKey] = (bucket.reasons[reasonKey] || 0) + 1;
  }

  function recordSendCall({ success, replayed }) {
    send.total += 1;
    if (success) {
      send.success += 1;
    } else {
      send.failure += 1;
    }
    if (replayed) {
      send.replayed += 1;
    }
  }

  function snapshot() {
    const http = {};
    for (const [routeKey, bucket] of httpByRoute.entries()) {
      http[routeKey] = {
        total: bucket.total,
        avgDurationMs: round(bucket.durationMs.total / Math.max(bucket.total, 1)),
        maxDurationMs: round(bucket.durationMs.max),
        statusCounts: bucket.statusCounts
      };
    }

    return {
      startedAt,
      logLevel: level,
      http,
      provider: {
        transcription: serializeProviderBucket(providerByCapability.transcription),
        extraction: serializeProviderBucket(providerByCapability.extraction)
      },
      send: {
        ...send,
        successRate: round(
          send.total > 0
            ? (send.success / send.total) * 100
            : 100
        )
      }
    };
  }

  return {
    createRequestContext,
    startTimer,
    elapsedMs,
    recordHttpRequest,
    recordProviderCall,
    recordSendCall,
    snapshot,
    log
  };
}

export function inferRoutePattern(_method, pathname) {
  const normalizedPath = typeof pathname === "string" && pathname ? pathname : "/";

  if (normalizedPath === "/health") {
    return "/health";
  }

  if (normalizedPath === "/health/ready") {
    return "/health/ready";
  }

  if (normalizedPath === "/metrics") {
    return "/metrics";
  }

  if (normalizedPath === "/api/jobs") {
    return "/api/jobs";
  }

  if (normalizedPath === "/api/providers/transcribe") {
    return "/api/providers/transcribe";
  }

  if (normalizedPath === "/api/providers/extract") {
    return "/api/providers/extract";
  }

  if (normalizedPath === "/api/media") {
    return "/api/media";
  }

  if (/^\/api\/media\/[^/]+\/[^/]+$/i.test(normalizedPath)) {
    return "/api/media/:orgId/:file";
  }

  if (/^\/api\/jobs\/[^/]+\/send$/i.test(normalizedPath)) {
    return "/api/jobs/:id/send";
  }

  if (/^\/api\/jobs\/[^/]+\/deposit\/status$/i.test(normalizedPath)) {
    return "/api/jobs/:id/deposit/status";
  }

  if (/^\/api\/jobs\/[^/]+\/deposit$/i.test(normalizedPath)) {
    return "/api/jobs/:id/deposit";
  }

  if (/^\/api\/jobs\/[^/]+$/i.test(normalizedPath)) {
    return "/api/jobs/:id";
  }

  if (normalizedPath === "/api/billing") {
    return "/api/billing";
  }
  if (normalizedPath === "/api/billing/checkout") {
    return "/api/billing/checkout";
  }
  if (normalizedPath === "/api/billing/portal") {
    return "/api/billing/portal";
  }
  if (normalizedPath === "/api/billing/signup") {
    return "/api/billing/signup";
  }
  if (normalizedPath === "/api/billing/signup/start") {
    return "/api/billing/signup/start";
  }
  if (normalizedPath === "/api/billing/signup/confirm") {
    return "/api/billing/signup/confirm";
  }
  if (normalizedPath === "/api/billing/onboard") {
    return "/api/billing/onboard";
  }
  if (normalizedPath === "/api/billing/pricing") {
    return "/api/billing/pricing";
  }
  if (normalizedPath === "/api/billing/webhook") {
    return "/api/billing/webhook";
  }
  if (normalizedPath === "/pricing" || normalizedPath === "/pricing.html") {
    return "/pricing";
  }
  if (normalizedPath === "/signup" || normalizedPath === "/signup.html") {
    return "/signup";
  }

  // The public/unauthenticated surface (sign-off, SMS consent, auth, org purge)
  // previously fell through to /_unknown entirely, making its latency/status
  // invisible in /metrics and impossible to gate on. Group each family into one
  // bucket rather than enumerating every alias and static-asset path.
  if (/^\/api\/auth(\/|$)/i.test(normalizedPath)) {
    return "/api/auth";
  }

  if (/^\/api\/orgs\/data(\/|$)/i.test(normalizedPath)) {
    return "/api/orgs/data";
  }

  if (/^\/api\/(public\/)?customer-signoffs(\/|$)/i.test(normalizedPath)) {
    return "/api/customer-signoffs";
  }

  if (/^\/api\/sms-consents(\/|$)/i.test(normalizedPath)) {
    return "/api/sms-consents";
  }

  if (
    /^\/(signoff|customer-signoff)(\.html)?$/i.test(normalizedPath)
    || /^\/src\/signoff/i.test(normalizedPath)
  ) {
    return "/signoff";
  }

  if (
    /^\/sms-consent(\.html)?$/i.test(normalizedPath)
    || /^\/src\/sms-consent/i.test(normalizedPath)
  ) {
    return "/sms-consent";
  }

  // Shared CSS tokens, letter chrome, and brand mark used by public pages on the API host.
  if (
    /^\/src\/public-tokens(\.css)?$/i.test(normalizedPath)
    || /^\/src\/public-letter(\.css)?$/i.test(normalizedPath)
    || /^\/src\/public-legal(\.css)?$/i.test(normalizedPath)
    || /^\/assets\/brand\//i.test(normalizedPath)
  ) {
    return "/public-page-assets";
  }

  return UNKNOWN_ROUTE_PATTERN;
}

function defaultEmitLog(eventLevel, serialized) {
  if (eventLevel === "error") {
    console.error(serialized);
    return;
  }

  if (eventLevel === "warn") {
    console.warn(serialized);
    return;
  }

  console.log(serialized);
}

function createProviderMetricsBucket() {
  return {
    total: 0,
    success: 0,
    failure: 0,
    fallback: 0,
    durationMs: {
      total: 0,
      max: 0
    },
    sources: {},
    reasons: {}
  };
}

function serializeProviderBucket(bucket) {
  return {
    total: bucket.total,
    success: bucket.success,
    failure: bucket.failure,
    fallback: bucket.fallback,
    fallbackRate: round(
      bucket.total > 0
        ? (bucket.fallback / bucket.total) * 100
        : 0
    ),
    avgDurationMs: round(bucket.durationMs.total / Math.max(bucket.total, 1)),
    maxDurationMs: round(bucket.durationMs.max),
    sources: bucket.sources,
    reasons: bucket.reasons
  };
}

function ensureHttpBucket(map, routeKey) {
  if (!map.has(routeKey)) {
    map.set(routeKey, {
      total: 0,
      durationMs: {
        total: 0,
        max: 0
      },
      statusCounts: {}
    });
  }

  return map.get(routeKey);
}

function resolveLogLevel(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (Object.hasOwn(LOG_LEVEL_WEIGHTS, normalized)) {
    return normalized;
  }

  return "info";
}

function shouldLog(configuredLevel, eventLevel) {
  const configuredWeight = LOG_LEVEL_WEIGHTS[configuredLevel] || LOG_LEVEL_WEIGHTS.info;
  const eventWeight = LOG_LEVEL_WEIGHTS[eventLevel] || LOG_LEVEL_WEIGHTS.info;
  return eventWeight >= configuredWeight;
}

function sanitizeRequestId(value) {
  if (typeof value !== "string") {
    return "";
  }

  const trimmed = value.trim().slice(0, 128);
  if (!trimmed) {
    return "";
  }

  return /^[A-Za-z0-9._:/-]+$/.test(trimmed) ? trimmed : "";
}

function sanitizeOrgId(value) {
  if (typeof value !== "string") {
    return "";
  }

  return value.trim().slice(0, 128);
}

function sanitizeMethod(value) {
  if (typeof value !== "string") {
    return "UNKNOWN";
  }

  const trimmed = value.trim().toUpperCase();
  return trimmed || "UNKNOWN";
}

function firstHeaderValue(value) {
  if (Array.isArray(value)) {
    return value.length > 0 ? value[0] : "";
  }

  return typeof value === "string" ? value : "";
}

function sanitizeMetricKey(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_:/-]/g, "")
    .slice(0, 80);

  return normalized || fallback;
}

function normalizeRoutePattern(value) {
  if (typeof value !== "string") {
    return UNKNOWN_ROUTE_PATTERN;
  }

  const normalized = value.trim();
  if (!normalized) {
    return UNKNOWN_ROUTE_PATTERN;
  }

  return KNOWN_ROUTE_PATTERNS.has(normalized)
    ? normalized
    : UNKNOWN_ROUTE_PATTERN;
}

function buildSafeLogFields(eventName, fields) {
  const allowedKeys = LOG_EVENT_FIELD_ALLOWLIST[eventName];
  if (!allowedKeys || !fields || typeof fields !== "object") {
    return {};
  }

  const safeFields = {};
  for (const key of allowedKeys) {
    if (SENSITIVE_LOG_FIELD_KEY_PATTERN.test(key)) {
      continue;
    }

    if (!Object.hasOwn(fields, key)) {
      continue;
    }

    const value = sanitizeLogFieldValue(key, fields[key]);
    if (value === undefined || value === "") {
      continue;
    }

    safeFields[key] = value;
  }

  return safeFields;
}

function sanitizeLogFieldValue(key, value) {
  if (SENSITIVE_LOG_FIELD_KEY_PATTERN.test(key)) {
    return undefined;
  }

  switch (key) {
    case "requestId":
    case "clientRequestId":
      return sanitizeRequestId(value) || "";
    case "requestIdSource":
      return value === "client" ? "client" : "server";
    case "method":
      return sanitizeMethod(value);
    case "route":
      return normalizeRoutePattern(value);
    case "path":
      return sanitizeLogText(value, 512);
    case "orgId":
      return sanitizeOrgId(value) || "";
    case "statusCode":
      return normalizeStatusCode(value);
    case "durationMs":
      return round(Math.max(0, toFiniteNumber(value, 0)));
    case "reason":
    case "source":
      return sanitizeMetricKey(value, "unknown");
    case "error":
      return sanitizeLogText(value, 240);
    case "jobId":
      return sanitizeLogText(value, 128);
    case "port":
      return normalizePort(value);
    case "baseUrl":
      return sanitizeLogText(value, 512);
    case "dataFile":
    case "storageLogFile":
      return sanitizeLogText(value, 512);
    case "storageMode":
      return sanitizeMetricKey(value, "unknown");
    default:
      return undefined;
  }
}

function sanitizeLogText(value, maxLength) {
  if (typeof value !== "string") {
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    return "";
  }

  return value.trim().slice(0, maxLength);
}

function normalizeStatusCode(value) {
  const number = Number.parseInt(String(value), 10);
  if (!Number.isFinite(number)) {
    return 500;
  }

  if (number < 100) {
    return 100;
  }

  if (number > 599) {
    return 599;
  }

  return number;
}

function normalizePort(value) {
  const number = Number.parseInt(String(value), 10);
  if (!Number.isFinite(number)) {
    return undefined;
  }

  if (number < 1 || number > 65535) {
    return undefined;
  }

  return number;
}

function toFiniteNumber(value, fallback) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function round(value) {
  return Number(value.toFixed(3));
}
