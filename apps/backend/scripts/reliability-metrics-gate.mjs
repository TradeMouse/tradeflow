const DEFAULT_METRICS_URL = "http://127.0.0.1:4180/metrics";
const DEFAULT_THRESHOLDS = Object.freeze({
  transcriptionFallbackRateMax: 25,
  transcriptionFailureRateMax: 5,
  extractionFailureRateMax: 5,
  sendSuccessRateMin: 99
});

const config = resolveConfig(process.env);
if (config.errors.length > 0) {
  printConfigErrors(config.errors);
  process.exitCode = 1;
  process.exit();
}

let payload;
try {
  payload = await fetchMetrics({
    url: config.metricsUrl,
    token: config.metricsToken,
    orgId: config.metricsOrgId
  });
} catch (error) {
  console.error("[FAIL] Unable to fetch metrics payload");
  console.error(`  URL: ${config.metricsUrl}`);
  console.error(`  Error: ${error?.message || "unknown error"}`);
  if (config.metricsTokenIsDefault && /HTTP 401/.test(error?.message || "")) {
    console.error(
      "  Hint: TRADEFLOW_METRICS_GATE_TOKEN is not set, so this run used the " +
      "local-dev fallback token (\"dev-local-token\"), which the target " +
      "environment rejected. Set TRADEFLOW_METRICS_GATE_TOKEN to a real " +
      "token for this environment rather than relying on the fallback."
    );
  }
  process.exitCode = 1;
  process.exit();
}

const metrics = payload?.metrics;
if (!isObject(metrics)) {
  console.error("[FAIL] Metrics payload is missing the 'metrics' object");
  console.error(`  URL: ${config.metricsUrl}`);
  process.exitCode = 1;
  process.exit();
}

const transcription = normalizeProviderBucket(metrics?.provider?.transcription);
const extraction = normalizeProviderBucket(metrics?.provider?.extraction);
const send = normalizeSendBucket(metrics?.send);
const http = normalizeHttpMetrics(metrics?.http);

const checks = [
  buildMaxRateCheck({
    label: "Transcription fallback rate",
    actualPercent: transcription.present ? fallbackRatePercent(transcription) : Number.NaN,
    maxPercent: config.thresholds.transcriptionFallbackRateMax,
    detail: transcription.present
      ? `fallback=${transcription.fallback}, total=${transcription.total}`
      : "metrics.provider.transcription is missing"
  }),
  buildMaxRateCheck({
    label: "Transcription failure rate",
    actualPercent: transcription.present
      ? ratePercent(transcription.failure, transcription.total, 0)
      : Number.NaN,
    maxPercent: config.thresholds.transcriptionFailureRateMax,
    detail: transcription.present
      ? `failure=${transcription.failure}, total=${transcription.total}`
      : "metrics.provider.transcription is missing"
  }),
  buildMaxRateCheck({
    label: "Extraction failure rate",
    actualPercent: extraction.present ? ratePercent(extraction.failure, extraction.total, 0) : Number.NaN,
    maxPercent: config.thresholds.extractionFailureRateMax,
    detail: extraction.present
      ? `failure=${extraction.failure}, total=${extraction.total}`
      : "metrics.provider.extraction is missing"
  }),
  buildMinRateCheck({
    label: "Send success rate",
    actualPercent: send.present ? sendSuccessRatePercent(send) : Number.NaN,
    minPercent: config.thresholds.sendSuccessRateMin,
    detail: send.present
      ? `success=${send.success}, total=${send.total}`
      : "metrics.send is missing"
  })
];

if (Number.isFinite(config.thresholds.http5xxRateMax)) {
  checks.push(
    buildMaxRateCheck({
      label: "HTTP 5xx rate",
      actualPercent: http.present ? ratePercent(http.serverErrors, http.total, 0) : Number.NaN,
      maxPercent: config.thresholds.http5xxRateMax,
      detail: http.present
        ? `5xx=${http.serverErrors}, total=${http.total}`
        : "metrics.http is missing"
    })
  );
}

printHeader({ config, payload });
const summary = printChecks(checks, {
  includeHttpSkip: !Number.isFinite(config.thresholds.http5xxRateMax)
});
printSummary(summary);

if (summary.requiredFailed > 0) {
  process.exitCode = 1;
}

async function fetchMetrics({ url, token, orgId }) {
  const headers = {
    accept: "application/json"
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  if (orgId) {
    headers["x-tradeflow-org"] = orgId;
  }

  const response = await fetch(url, {
    method: "GET",
    headers
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from metrics endpoint`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error("Metrics endpoint did not return valid JSON");
  }
}

function resolveConfig(env) {
  const errors = [];
  const metricsUrl = sanitizeString(env.TRADEFLOW_METRICS_GATE_URL, 4096) || DEFAULT_METRICS_URL;
  const metricsTokenIsDefault = !sanitizeString(env.TRADEFLOW_METRICS_GATE_TOKEN, 512);
  const metricsToken = sanitizeString(env.TRADEFLOW_METRICS_GATE_TOKEN, 512) || "dev-local-token";
  const metricsOrgId = sanitizeString(env.TRADEFLOW_METRICS_GATE_ORG_ID, 128) || "org-demo";

  const transcriptionFallbackRateMax = parseRatePercentEnv({
    rawValue: env.TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FALLBACK_RATE_MAX,
    fallback: DEFAULT_THRESHOLDS.transcriptionFallbackRateMax,
    label: "TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FALLBACK_RATE_MAX"
  });
  if (!transcriptionFallbackRateMax.ok) {
    errors.push(transcriptionFallbackRateMax.error);
  }

  const transcriptionFailureRateMax = parseRatePercentEnv({
    rawValue: env.TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FAILURE_RATE_MAX,
    fallback: DEFAULT_THRESHOLDS.transcriptionFailureRateMax,
    label: "TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FAILURE_RATE_MAX"
  });
  if (!transcriptionFailureRateMax.ok) {
    errors.push(transcriptionFailureRateMax.error);
  }

  const extractionFailureRateMax = parseRatePercentEnv({
    rawValue: env.TRADEFLOW_METRICS_GATE_EXTRACTION_FAILURE_RATE_MAX,
    fallback: DEFAULT_THRESHOLDS.extractionFailureRateMax,
    label: "TRADEFLOW_METRICS_GATE_EXTRACTION_FAILURE_RATE_MAX"
  });
  if (!extractionFailureRateMax.ok) {
    errors.push(extractionFailureRateMax.error);
  }

  const sendSuccessRateMin = parseRatePercentEnv({
    rawValue: env.TRADEFLOW_METRICS_GATE_SEND_SUCCESS_RATE_MIN,
    fallback: DEFAULT_THRESHOLDS.sendSuccessRateMin,
    label: "TRADEFLOW_METRICS_GATE_SEND_SUCCESS_RATE_MIN"
  });
  if (!sendSuccessRateMin.ok) {
    errors.push(sendSuccessRateMin.error);
  }

  const http5xxRateMax = parseOptionalRatePercentEnv({
    rawValue: env.TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX,
    label: "TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX"
  });
  if (!http5xxRateMax.ok) {
    errors.push(http5xxRateMax.error);
  }

  return {
    errors,
    metricsUrl,
    metricsToken,
    metricsTokenIsDefault,
    metricsOrgId,
    thresholds: {
      transcriptionFallbackRateMax: transcriptionFallbackRateMax.value,
      transcriptionFailureRateMax: transcriptionFailureRateMax.value,
      extractionFailureRateMax: extractionFailureRateMax.value,
      sendSuccessRateMin: sendSuccessRateMin.value,
      http5xxRateMax: http5xxRateMax.value
    }
  };
}

function printHeader({ config, payload }) {
  console.log("Tradeflow Reliability Metrics Gate");
  console.log("----------------------------------");
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log(`Metrics URL: ${config.metricsUrl}`);
  console.log(`Metrics auth token: ${config.metricsToken ? "configured" : "not configured"}`);
  console.log(`Metrics org scope: ${config.metricsOrgId || "none"}`);
  console.log(`Source service: ${sanitizeString(payload?.service, 128) || "unknown"}`);
  console.log("Thresholds:");
  console.log(
    `- transcription fallback rate <= ${toPercent(config.thresholds.transcriptionFallbackRateMax)}`
  );
  console.log(
    `- transcription failure rate <= ${toPercent(config.thresholds.transcriptionFailureRateMax)}`
  );
  console.log(`- extraction failure rate <= ${toPercent(config.thresholds.extractionFailureRateMax)}`);
  console.log(`- send success rate >= ${toPercent(config.thresholds.sendSuccessRateMin)}`);
  if (Number.isFinite(config.thresholds.http5xxRateMax)) {
    console.log(`- http 5xx rate <= ${toPercent(config.thresholds.http5xxRateMax)}`);
  } else {
    console.log("- http 5xx rate check: disabled");
  }
  console.log("");
}

function printChecks(checks, { includeHttpSkip }) {
  let requiredTotal = 0;
  let requiredFailed = 0;

  for (const check of checks) {
    requiredTotal += 1;
    const passed = check.ok;
    if (!passed) {
      requiredFailed += 1;
    }

    console.log(`[${passed ? "PASS" : "FAIL"}] ${check.label}`);
    if (check.detail) {
      console.log(`  Detail: ${check.detail}`);
    }
    console.log("");
  }

  if (includeHttpSkip) {
    console.log("[SKIP] HTTP 5xx rate");
    console.log("  Detail: Set TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX to enforce this check.");
    console.log("");
  }

  return {
    requiredTotal,
    requiredFailed
  };
}

function printSummary({ requiredTotal, requiredFailed }) {
  console.log("Summary");
  console.log("-------");
  console.log(`Required checks failed: ${requiredFailed}/${requiredTotal}`);
  if (requiredFailed > 0) {
    console.log("Gate result: FAIL");
    return;
  }

  console.log("Gate result: PASS");
}

function buildMaxRateCheck({ label, actualPercent, maxPercent, detail }) {
  if (!Number.isFinite(actualPercent)) {
    return {
      label: `${label} <= ${toPercent(maxPercent)}`,
      ok: false,
      detail: `${detail}; actual=unavailable`
    };
  }

  return {
    label: `${label} <= ${toPercent(maxPercent)}`,
    ok: actualPercent <= maxPercent,
    detail: `${detail}; actual=${toPercent(actualPercent)}`
  };
}

function buildMinRateCheck({ label, actualPercent, minPercent, detail }) {
  if (!Number.isFinite(actualPercent)) {
    return {
      label: `${label} >= ${toPercent(minPercent)}`,
      ok: false,
      detail: `${detail}; actual=unavailable`
    };
  }

  return {
    label: `${label} >= ${toPercent(minPercent)}`,
    ok: actualPercent >= minPercent,
    detail: `${detail}; actual=${toPercent(actualPercent)}`
  };
}

function normalizeProviderBucket(value) {
  if (!isObject(value)) {
    return {
      present: false,
      total: 0,
      fallback: 0,
      failure: 0,
      fallbackRate: null
    };
  }

  return {
    present: true,
    total: toNonNegativeNumber(value.total),
    fallback: toNonNegativeNumber(value.fallback),
    failure: toNonNegativeNumber(value.failure),
    fallbackRate: toBoundedRate(value.fallbackRate)
  };
}

function normalizeSendBucket(value) {
  if (!isObject(value)) {
    return {
      present: false,
      total: 0,
      success: 0,
      successRate: null
    };
  }

  return {
    present: true,
    total: toNonNegativeNumber(value.total),
    success: toNonNegativeNumber(value.success),
    successRate: toBoundedRate(value.successRate)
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
      if (Number.isFinite(statusCode)) {
        total += count;
        if (statusCode >= 500 && statusCode <= 599) {
          serverErrors += count;
        }
      }
    }
  }

  return {
    present: true,
    total,
    serverErrors
  };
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
  const trimmed = rawValue.trim();
  const percentSuffix = trimmed.endsWith("%");
  const normalized = percentSuffix ? trimmed.slice(0, -1).trim() : trimmed;
  const parsed = Number(normalized);

  if (!Number.isFinite(parsed)) {
    return {
      ok: false,
      value: 0,
      error: `${label} must be a number (examples: 5, 5%, 0.05).`
    };
  }

  let resolved = parsed;
  if (!percentSuffix && parsed >= 0 && parsed <= 1) {
    resolved = parsed * 100;
  }

  if (resolved < 0 || resolved > 100) {
    return {
      ok: false,
      value: 0,
      error: `${label} must resolve to a percent between 0 and 100.`
    };
  }

  return {
    ok: true,
    value: resolved
  };
}

function printConfigErrors(errors) {
  console.error("Tradeflow Reliability Metrics Gate");
  console.error("----------------------------------");
  console.error("Configuration errors:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  console.error("");
  console.error("Required env format:");
  console.error("- Rate values accept percent or ratio (examples: 5, 5%, 0.05).");
}

function toNonNegativeNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return 0;
  }
  return number;
}

function toBoundedRate(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) {
    return null;
  }
  return number;
}

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    return value.trim().slice(0, maxLength);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return "";
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toPercent(value) {
  if (!Number.isFinite(value)) {
    return "0.00%";
  }
  return `${value.toFixed(2)}%`;
}
