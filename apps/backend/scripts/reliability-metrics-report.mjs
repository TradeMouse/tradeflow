import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_THRESHOLDS = Object.freeze({
  transcriptionFallbackRateMax: 25,
  transcriptionFailureRateMax: 5,
  extractionFailureRateMax: 5,
  sendSuccessRateMin: 99,
  http5xxRateMax: null
});
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDirectory, "../../..");
const defaultOutputDirectory = resolve(repoRoot, "tmp/reliability-reports");

const config = resolveConfig(process.env);
if (config.errors.length > 0) {
  printConfigErrors(config.errors);
  process.exitCode = 1;
  process.exit();
}

const reportStartedAt = new Date().toISOString();
const requestId = `metrics-report-${compactTimestamp(new Date())}`;

const probeHeaders = {
  accept: "application/json",
  "x-request-id": requestId
};
const metricsHeaders = {
  ...probeHeaders
};
if (config.metricsToken) {
  metricsHeaders.authorization = `Bearer ${config.metricsToken}`;
}
if (config.metricsOrgId) {
  metricsHeaders["x-tradeflow-org"] = config.metricsOrgId;
}

const metricsResponse = await fetchJson(config.metricsUrl, metricsHeaders);
if (!metricsResponse.ok || !isObject(metricsResponse.body?.metrics)) {
  console.error("[FAIL] Unable to collect /metrics snapshot for reliability report");
  console.error(`  URL: ${config.metricsUrl}`);
  console.error(`  Status: ${metricsResponse.status ?? "unavailable"}`);
  console.error(`  Error: ${metricsResponse.error || "metrics payload missing 'metrics' object"}`);
  process.exitCode = 1;
  process.exit();
}

const healthResponse = await fetchJson(config.healthUrl, probeHeaders);
const readyResponse = await fetchJson(config.readyUrl, probeHeaders);

const metricsSnapshot = metricsResponse.body.metrics;
const transcription = normalizeProviderBucket(metricsSnapshot?.provider?.transcription);
const extraction = normalizeProviderBucket(metricsSnapshot?.provider?.extraction);
const send = normalizeSendBucket(metricsSnapshot?.send);
const http = normalizeHttpMetrics(metricsSnapshot?.http);

const checks = buildChecks({
  transcription,
  extraction,
  send,
  http,
  thresholds: config.thresholds
});
const breachCount = checks.filter((check) => check.required && check.status === "FAIL").length;

const summary = {
  status: breachCount > 0 ? "BREACH" : "OK",
  requiredChecks: checks.filter((check) => check.required).length,
  requiredBreaches: breachCount,
  generatedAt: reportStartedAt
};

const report = {
  generatedAt: reportStartedAt,
  requestId,
  config: {
    metricsUrl: config.metricsUrl,
    healthUrl: config.healthUrl,
    readyUrl: config.readyUrl,
    metricsOrgId: config.metricsOrgId,
    failOnBreach: config.failOnBreach,
    thresholds: config.thresholds
  },
  endpoints: {
    metrics: summarizeEndpointResponse(metricsResponse),
    health: summarizeEndpointResponse(healthResponse),
    ready: summarizeEndpointResponse(readyResponse)
  },
  service: sanitizeString(metricsResponse.body?.service, 128) || "unknown",
  serviceTime: sanitizeString(metricsResponse.body?.time, 128) || "",
  health: isObject(healthResponse.body)
    ? {
        ok: healthResponse.body.ok === true,
        persistenceStrictMode: Boolean(healthResponse.body.persistenceStrictMode),
        persistence: healthResponse.body.persistence || null,
        providerReadiness: healthResponse.body.providerReadiness || null
      }
    : null,
  ready: isObject(readyResponse.body)
    ? {
        ready: readyResponse.body.ready === true,
        persistenceStrictMode: Boolean(readyResponse.body.persistenceStrictMode),
        persistence: readyResponse.body.persistence || null,
        providerReadiness: readyResponse.body.providerReadiness || null
      }
    : null,
  kpis: {
    transcriptionFallbackRate: toSafePercent(transcription.present ? fallbackRatePercent(transcription) : Number.NaN),
    transcriptionFailureRate: toSafePercent(
      transcription.present ? ratePercent(transcription.failure, transcription.total, 0) : Number.NaN
    ),
    extractionFailureRate: toSafePercent(
      extraction.present ? ratePercent(extraction.failure, extraction.total, 0) : Number.NaN
    ),
    sendSuccessRate: toSafePercent(send.present ? sendSuccessRatePercent(send) : Number.NaN),
    http5xxRate: toSafePercent(http.present ? ratePercent(http.serverErrors, http.total, 0) : Number.NaN)
  },
  checks,
  metrics: {
    provider: {
      transcription: transcription.raw,
      extraction: extraction.raw
    },
    send: send.raw,
    http: metricsSnapshot?.http || {}
  },
  topHttpRoutesByVolume: topHttpRoutesByVolume(metricsSnapshot?.http, 8),
  summary
};

await mkdir(config.outputDirectory, { recursive: true });
const stamp = compactTimestamp(new Date());
const jsonPath = resolve(config.outputDirectory, `reliability-report-${stamp}.json`);
const markdownPath = resolve(config.outputDirectory, `reliability-report-${stamp}.md`);

await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
await writeFile(markdownPath, renderMarkdownReport(report), "utf8");

console.log("Tradeflow Reliability Metrics Report");
console.log("-----------------------------------");
console.log(`Generated: ${report.generatedAt}`);
console.log(`Summary status: ${summary.status}`);
console.log(`Required check breaches: ${summary.requiredBreaches}/${summary.requiredChecks}`);
console.log(`JSON report written: ${jsonPath}`);
console.log(`Markdown report written: ${markdownPath}`);

if (config.failOnBreach && breachCount > 0) {
  process.exitCode = 1;
}

function resolveConfig(env) {
  const errors = [];
  const metricsUrl = sanitizeString(env.TRADEFLOW_METRICS_REPORT_URL, 4096)
    || sanitizeString(env.TRADEFLOW_METRICS_GATE_URL, 4096)
    || "http://127.0.0.1:4180/metrics";
  let parsedMetricsUrl;
  try {
    parsedMetricsUrl = new URL(metricsUrl);
  } catch {
    errors.push("TRADEFLOW_METRICS_REPORT_URL must be a valid URL.");
  }

  const baseOrigin = parsedMetricsUrl ? `${parsedMetricsUrl.protocol}//${parsedMetricsUrl.host}` : "";
  const healthUrl = sanitizeString(env.TRADEFLOW_METRICS_REPORT_HEALTH_URL, 4096)
    || (baseOrigin ? `${baseOrigin}/health` : "");
  const readyUrl = sanitizeString(env.TRADEFLOW_METRICS_REPORT_READY_URL, 4096)
    || (baseOrigin ? `${baseOrigin}/health/ready` : "");
  const metricsToken = sanitizeString(env.TRADEFLOW_METRICS_REPORT_TOKEN, 512)
    || sanitizeString(env.TRADEFLOW_METRICS_GATE_TOKEN, 512)
    || "dev-local-token";
  const metricsOrgId = sanitizeString(env.TRADEFLOW_METRICS_REPORT_ORG_ID, 128)
    || sanitizeString(env.TRADEFLOW_METRICS_GATE_ORG_ID, 128)
    || "org-demo";
  const outputDirectory = sanitizeString(env.TRADEFLOW_METRICS_REPORT_OUTPUT_DIR, 4096)
    || defaultOutputDirectory;
  const failOnBreach = parseBooleanEnv(env.TRADEFLOW_METRICS_REPORT_FAIL_ON_BREACH, false);

  const transcriptionFallbackRateMax = parseRatePercentEnv({
    rawValue: firstDefined(
      env.TRADEFLOW_METRICS_REPORT_TRANSCRIPTION_FALLBACK_RATE_MAX,
      env.TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FALLBACK_RATE_MAX
    ),
    fallback: DEFAULT_THRESHOLDS.transcriptionFallbackRateMax,
    label: "TRADEFLOW_METRICS_REPORT_TRANSCRIPTION_FALLBACK_RATE_MAX"
  });
  if (!transcriptionFallbackRateMax.ok) {
    errors.push(transcriptionFallbackRateMax.error);
  }

  const transcriptionFailureRateMax = parseRatePercentEnv({
    rawValue: firstDefined(
      env.TRADEFLOW_METRICS_REPORT_TRANSCRIPTION_FAILURE_RATE_MAX,
      env.TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FAILURE_RATE_MAX
    ),
    fallback: DEFAULT_THRESHOLDS.transcriptionFailureRateMax,
    label: "TRADEFLOW_METRICS_REPORT_TRANSCRIPTION_FAILURE_RATE_MAX"
  });
  if (!transcriptionFailureRateMax.ok) {
    errors.push(transcriptionFailureRateMax.error);
  }

  const extractionFailureRateMax = parseRatePercentEnv({
    rawValue: firstDefined(
      env.TRADEFLOW_METRICS_REPORT_EXTRACTION_FAILURE_RATE_MAX,
      env.TRADEFLOW_METRICS_GATE_EXTRACTION_FAILURE_RATE_MAX
    ),
    fallback: DEFAULT_THRESHOLDS.extractionFailureRateMax,
    label: "TRADEFLOW_METRICS_REPORT_EXTRACTION_FAILURE_RATE_MAX"
  });
  if (!extractionFailureRateMax.ok) {
    errors.push(extractionFailureRateMax.error);
  }

  const sendSuccessRateMin = parseRatePercentEnv({
    rawValue: firstDefined(
      env.TRADEFLOW_METRICS_REPORT_SEND_SUCCESS_RATE_MIN,
      env.TRADEFLOW_METRICS_GATE_SEND_SUCCESS_RATE_MIN
    ),
    fallback: DEFAULT_THRESHOLDS.sendSuccessRateMin,
    label: "TRADEFLOW_METRICS_REPORT_SEND_SUCCESS_RATE_MIN"
  });
  if (!sendSuccessRateMin.ok) {
    errors.push(sendSuccessRateMin.error);
  }

  const http5xxRateMax = parseOptionalRatePercentEnv({
    rawValue: firstDefined(
      env.TRADEFLOW_METRICS_REPORT_HTTP_5XX_RATE_MAX,
      env.TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX
    ),
    label: "TRADEFLOW_METRICS_REPORT_HTTP_5XX_RATE_MAX"
  });
  if (!http5xxRateMax.ok) {
    errors.push(http5xxRateMax.error);
  }

  if (!healthUrl) {
    errors.push("TRADEFLOW_METRICS_REPORT_HEALTH_URL could not be resolved.");
  }
  if (!readyUrl) {
    errors.push("TRADEFLOW_METRICS_REPORT_READY_URL could not be resolved.");
  }

  return {
    errors,
    metricsUrl,
    healthUrl,
    readyUrl,
    metricsToken,
    metricsOrgId,
    outputDirectory,
    failOnBreach,
    thresholds: {
      transcriptionFallbackRateMax: transcriptionFallbackRateMax.value,
      transcriptionFailureRateMax: transcriptionFailureRateMax.value,
      extractionFailureRateMax: extractionFailureRateMax.value,
      sendSuccessRateMin: sendSuccessRateMin.value,
      http5xxRateMax: http5xxRateMax.value
    }
  };
}

async function fetchJson(url, headers) {
  let response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers
    });
  } catch (error) {
    return {
      ok: false,
      status: null,
      body: null,
      error: error?.message || "network_error",
      requestIdHeader: ""
    };
  }

  const requestIdHeader = sanitizeString(
    response.headers.get("x-tradeflow-request-id") || "",
    128
  );
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  return {
    ok: response.ok,
    status: response.status,
    body,
    requestIdHeader,
    error: response.ok ? null : `HTTP ${response.status}`
  };
}

function summarizeEndpointResponse(response) {
  return {
    ok: Boolean(response.ok),
    status: response.status,
    requestId: response.requestIdHeader || "",
    error: response.error || null
  };
}

function buildChecks({ transcription, extraction, send, http, thresholds }) {
  // A missing bucket is "unavailable", not "healthy" -- computing a rate
  // from an absent bucket's zero-valued fields previously reported 0%
  // failure / 100% send success from *no data at all*, which could let this
  // report exit OK in exactly the situation where reliability-metrics-gate.mjs
  // (which treats a missing bucket as NaN and fails closed) would fail. Mirror
  // the gate's fail-closed handling here so the two scripts agree.
  const checks = [
    buildMaxCheck({
      label: "Transcription fallback rate",
      actual: transcription.present ? fallbackRatePercent(transcription) : Number.NaN,
      max: thresholds.transcriptionFallbackRateMax,
      detail: transcription.present
        ? `fallback=${transcription.fallback}, total=${transcription.total}`
        : "metrics.provider.transcription missing",
      required: true
    }),
    buildMaxCheck({
      label: "Transcription failure rate",
      actual: transcription.present
        ? ratePercent(transcription.failure, transcription.total, 0)
        : Number.NaN,
      max: thresholds.transcriptionFailureRateMax,
      detail: transcription.present
        ? `failure=${transcription.failure}, total=${transcription.total}`
        : "metrics.provider.transcription missing",
      required: true
    }),
    buildMaxCheck({
      label: "Extraction failure rate",
      actual: extraction.present ? ratePercent(extraction.failure, extraction.total, 0) : Number.NaN,
      max: thresholds.extractionFailureRateMax,
      detail: extraction.present
        ? `failure=${extraction.failure}, total=${extraction.total}`
        : "metrics.provider.extraction missing",
      required: true
    }),
    buildMinCheck({
      label: "Send success rate",
      actual: send.present ? sendSuccessRatePercent(send) : Number.NaN,
      min: thresholds.sendSuccessRateMin,
      detail: send.present
        ? `success=${send.success}, total=${send.total}`
        : "metrics.send missing",
      required: true
    })
  ];

  if (Number.isFinite(thresholds.http5xxRateMax)) {
    checks.push(
      buildMaxCheck({
        label: "HTTP 5xx rate",
        actual: http.present ? ratePercent(http.serverErrors, http.total, 0) : Number.NaN,
        max: thresholds.http5xxRateMax,
        detail: http.present
          ? `5xx=${http.serverErrors}, total=${http.total}`
          : "metrics.http missing",
        required: true
      })
    );
  } else {
    checks.push({
      label: "HTTP 5xx rate",
      comparator: "<=",
      thresholdPercent: null,
      actualPercent: ratePercent(http.serverErrors, http.total, 0),
      status: "SKIP",
      detail: "Set TRADEFLOW_METRICS_REPORT_HTTP_5XX_RATE_MAX to enforce",
      required: false
    });
  }

  return checks;
}

function buildMaxCheck({ label, actual, max, detail, required }) {
  const hasActual = Number.isFinite(actual);
  const ok = hasActual && actual <= max;
  return {
    label,
    comparator: "<=",
    thresholdPercent: max,
    actualPercent: hasActual ? actual : null,
    status: ok ? "PASS" : "FAIL",
    detail: `${detail}; actual=${hasActual ? toPercent(actual) : "unavailable"}`,
    required: Boolean(required)
  };
}

function buildMinCheck({ label, actual, min, detail, required }) {
  const hasActual = Number.isFinite(actual);
  const ok = hasActual && actual >= min;
  return {
    label,
    comparator: ">=",
    thresholdPercent: min,
    actualPercent: hasActual ? actual : null,
    status: ok ? "PASS" : "FAIL",
    detail: `${detail}; actual=${hasActual ? toPercent(actual) : "unavailable"}`,
    required: Boolean(required)
  };
}

function normalizeProviderBucket(value) {
  if (!isObject(value)) {
    return {
      present: false,
      total: 0,
      success: 0,
      failure: 0,
      fallback: 0,
      fallbackRate: null,
      raw: {}
    };
  }

  return {
    present: true,
    total: toNonNegativeNumber(value.total),
    success: toNonNegativeNumber(value.success),
    failure: toNonNegativeNumber(value.failure),
    fallback: toNonNegativeNumber(value.fallback),
    fallbackRate: toBoundedRate(value.fallbackRate),
    raw: value
  };
}

function normalizeSendBucket(value) {
  if (!isObject(value)) {
    return {
      present: false,
      total: 0,
      success: 0,
      failure: 0,
      successRate: null,
      raw: {}
    };
  }

  return {
    present: true,
    total: toNonNegativeNumber(value.total),
    success: toNonNegativeNumber(value.success),
    failure: toNonNegativeNumber(value.failure),
    successRate: toBoundedRate(value.successRate),
    raw: value
  };
}

function normalizeHttpMetrics(value) {
  if (!isObject(value)) {
    return {
      present: false,
      total: 0,
      serverErrors: 0
    };
  }

  let total = 0;
  let serverErrors = 0;
  for (const routeBucket of Object.values(value)) {
    if (!isObject(routeBucket) || !isObject(routeBucket.statusCounts)) {
      continue;
    }
    for (const [statusCodeKey, countValue] of Object.entries(routeBucket.statusCounts)) {
      const count = toNonNegativeNumber(countValue);
      if (count <= 0) {
        continue;
      }

      const statusCode = Number(statusCodeKey);
      if (!Number.isFinite(statusCode)) {
        continue;
      }

      total += count;
      if (statusCode >= 500 && statusCode <= 599) {
        serverErrors += count;
      }
    }
  }

  return {
    present: true,
    total,
    serverErrors
  };
}

function topHttpRoutesByVolume(httpMetrics, limit) {
  if (!isObject(httpMetrics)) {
    return [];
  }

  const rows = [];
  for (const [routeKey, routeBucket] of Object.entries(httpMetrics)) {
    if (!isObject(routeBucket) || !isObject(routeBucket.statusCounts)) {
      continue;
    }
    let routeTotal = 0;
    let route5xx = 0;
    for (const [statusCodeKey, countValue] of Object.entries(routeBucket.statusCounts)) {
      const count = toNonNegativeNumber(countValue);
      const statusCode = Number(statusCodeKey);
      if (!Number.isFinite(statusCode) || count <= 0) {
        continue;
      }
      routeTotal += count;
      if (statusCode >= 500 && statusCode <= 599) {
        route5xx += count;
      }
    }

    rows.push({
      route: sanitizeString(routeKey, 256),
      total: routeTotal,
      serverErrors: route5xx,
      serverErrorRate: toSafePercent(ratePercent(route5xx, routeTotal, 0))
    });
  }

  rows.sort((a, b) => b.total - a.total);
  return rows.slice(0, Math.max(1, Math.min(limit, rows.length)));
}

function renderMarkdownReport(report) {
  const lines = [
    "# Tradeflow Reliability Metrics Report",
    "",
    `Generated: ${report.generatedAt}`,
    `Request ID: ${report.requestId}`,
    `Summary: **${report.summary.status}** (${report.summary.requiredBreaches}/${report.summary.requiredChecks} required checks breached)`,
    "",
    "## Endpoints",
    "",
    "| Endpoint | URL | Status | Request ID |",
    "| --- | --- | --- | --- |",
    `| /metrics | \`${report.config.metricsUrl}\` | ${formatStatusCode(report.endpoints.metrics.status)} | \`${report.endpoints.metrics.requestId || "n/a"}\` |`,
    `| /health | \`${report.config.healthUrl}\` | ${formatStatusCode(report.endpoints.health.status)} | \`${report.endpoints.health.requestId || "n/a"}\` |`,
    `| /health/ready | \`${report.config.readyUrl}\` | ${formatStatusCode(report.endpoints.ready.status)} | \`${report.endpoints.ready.requestId || "n/a"}\` |`,
    "",
    "## KPI Checks",
    "",
    "| Check | Status | Actual | Threshold | Detail |",
    "| --- | --- | --- | --- | --- |"
  ];

  for (const check of report.checks) {
    const actual = Number.isFinite(check.actualPercent) ? toPercent(check.actualPercent) : "n/a";
    const threshold = Number.isFinite(check.thresholdPercent)
      ? `${check.comparator} ${toPercent(check.thresholdPercent)}`
      : "n/a";
    lines.push(
      `| ${escapeMarkdown(check.label)} | ${check.status} | ${actual} | ${threshold} | ${escapeMarkdown(check.detail)} |`
    );
  }

  lines.push(
    "",
    "## Top HTTP Routes by Volume",
    "",
    "| Route | Total | 5xx | 5xx Rate |",
    "| --- | ---: | ---: | ---: |"
  );

  if (report.topHttpRoutesByVolume.length === 0) {
    lines.push("| _none_ | 0 | 0 | 0.00% |");
  } else {
    for (const row of report.topHttpRoutesByVolume) {
      lines.push(
        `| ${escapeMarkdown(row.route)} | ${row.total} | ${row.serverErrors} | ${toPercent(row.serverErrorRate)} |`
      );
    }
  }

  lines.push("");
  return `${lines.join("\n")}\n`;
}

function escapeMarkdown(value) {
  if (typeof value !== "string" || !value) {
    return "";
  }
  return value.replace(/\|/g, "\\|");
}

function formatStatusCode(statusCode) {
  if (Number.isFinite(statusCode)) {
    return String(statusCode);
  }
  return "n/a";
}

function fallbackRatePercent(providerBucket) {
  if (Number.isFinite(providerBucket.fallbackRate)) {
    return providerBucket.fallbackRate;
  }
  return ratePercent(providerBucket.fallback, providerBucket.total, 0);
}

function sendSuccessRatePercent(sendBucket) {
  if (Number.isFinite(sendBucket.successRate)) {
    return sendBucket.successRate;
  }
  return ratePercent(sendBucket.success, sendBucket.total, 100);
}

function ratePercent(numerator, denominator, whenZeroDenominator) {
  const safeNumerator = toNonNegativeNumber(numerator);
  const safeDenominator = toNonNegativeNumber(denominator);
  if (safeDenominator <= 0) {
    return whenZeroDenominator;
  }
  return (safeNumerator / safeDenominator) * 100;
}

function toSafePercent(value) {
  if (!Number.isFinite(value)) {
    return null;
  }
  return Number(value);
}

function parseRatePercentEnv({ rawValue, fallback, label }) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return {
      ok: true,
      value: fallback
    };
  }
  return parseRatePercentRaw(rawValue, label);
}

function parseOptionalRatePercentEnv({ rawValue, label }) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return {
      ok: true,
      value: null
    };
  }
  return parseRatePercentRaw(rawValue, label);
}

function parseRatePercentRaw(rawValue, label) {
  const normalized = rawValue.trim().replace(/%$/, "");
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return {
      ok: false,
      value: null,
      error: `${label} must be a number between 0 and 100 (inclusive). Received '${rawValue}'.`
    };
  }

  return {
    ok: true,
    value: parsed <= 1 ? parsed * 100 : parsed
  };
}

function parseBooleanEnv(rawValue, fallback) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return fallback;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return fallback;
}

function firstDefined(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return undefined;
}

function compactTimestamp(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  const second = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}-${hour}${minute}${second}Z`;
}

function toPercent(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }
  return `${value.toFixed(2)}%`;
}

function toNonNegativeNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return 0;
  }
  return numeric;
}

function toBoundedRate(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) {
    return null;
  }
  return numeric;
}

function sanitizeString(value, maxLength) {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.slice(0, maxLength);
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function printConfigErrors(errors) {
  console.error("[FAIL] Invalid reliability report configuration");
  for (const error of errors) {
    console.error(`  - ${error}`);
  }
}
