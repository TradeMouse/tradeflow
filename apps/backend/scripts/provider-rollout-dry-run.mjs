import { createProviderPipeline } from "../src/provider-pipeline.js";

const DEEPGRAM_DEFAULT_URL = "https://api.deepgram.com/v1/listen";
const OPENAI_DEFAULT_URL = "https://api.openai.com/v1/chat/completions";

const env = process.env;
const nowIso = new Date().toISOString();
const productionMode = isProductionNodeEnv(env.NODE_ENV);
const providerStrictMode = parseBooleanEnv(env.TRADEFLOW_PROVIDER_STRICT_MODE, false);
const urlPolicy = resolveProviderUrlPolicy(env);
const providerDetails = resolveProviderDetails(env, urlPolicy);
const authValidation = validateAuthTokenMap(env.TRADEFLOW_AUTH_TOKENS, { production: productionMode });
const pipeline = createProviderPipeline({
  env,
  fetchImpl: async () => {
    throw new Error("dry_run_fetch_not_expected");
  }
});
const readiness = pipeline.getReadinessSnapshot();
const timeoutChecks = buildTimeoutChecks(env);

const checks = [
  {
    key: "provider-strict-mode",
    label: "Provider strict mode is enabled for rollout",
    required: productionMode,
    ok: providerStrictMode,
    detail: providerStrictMode
      ? "TRADEFLOW_PROVIDER_STRICT_MODE resolves to true."
      : "TRADEFLOW_PROVIDER_STRICT_MODE resolves to false.",
    remediation: [
      "Set TRADEFLOW_PROVIDER_STRICT_MODE=true before production cutover so provider failures fail closed."
    ]
  },
  {
    key: "provider-url-strict-mode",
    label: "Provider URL strict policy is enabled",
    required: true,
    ok: urlPolicy.strictMode,
    detail: urlPolicy.strictMode
      ? "TRADEFLOW_PROVIDER_URL_STRICT_MODE resolves to true."
      : "TRADEFLOW_PROVIDER_URL_STRICT_MODE resolves to false.",
    remediation: [
      "Set TRADEFLOW_PROVIDER_URL_STRICT_MODE=true to enforce HTTPS/host policy checks."
    ]
  },
  {
    key: "provider-url-host-allowlist",
    label: "Provider host allowlist is explicitly configured",
    required: false,
    ok: urlPolicy.allowedHosts.size > 0,
    detail: urlPolicy.allowedHosts.size > 0
      ? `TRADEFLOW_PROVIDER_ALLOWED_HOSTS parsed ${urlPolicy.allowedHosts.size} host(s).`
      : "No TRADEFLOW_PROVIDER_ALLOWED_HOSTS entries were parsed.",
    remediation: [
      "Set TRADEFLOW_PROVIDER_ALLOWED_HOSTS to approved provider hostnames (comma or space separated)."
    ]
  },
  {
    key: "provider-url-localhost-http-exception",
    label: "Localhost HTTP exception is disabled for production",
    required: productionMode,
    ok: !urlPolicy.allowLocalhostHttp,
    detail: urlPolicy.allowLocalhostHttp
      ? "TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP resolves to true."
      : "TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP resolves to false.",
    remediation: [
      "Set TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP=false in production-like environments."
    ]
  },
  {
    key: "provider-url-allowlist-parse",
    label: "Provider host allowlist entries are parseable",
    required: false,
    ok: urlPolicy.invalidHostEntries.length === 0,
    detail: urlPolicy.invalidHostEntries.length === 0
      ? "All host allowlist entries were parseable."
      : `Ignored invalid host entries: ${urlPolicy.invalidHostEntries.join(", ")}`,
    remediation: [
      "Fix malformed TRADEFLOW_PROVIDER_ALLOWED_HOSTS entries so they parse into hostnames."
    ]
  },
  {
    key: "provider-readiness-transcription",
    label: "Transcription provider configuration is ready",
    required: true,
    ok: readiness.transcription.configured,
    detail: readiness.transcription.configured
      ? summarizeTranscriptionProvider(providerDetails)
      : summarizeTranscriptionFailure(providerDetails),
    remediation: transcriptionRemediation(providerDetails)
  },
  {
    key: "provider-readiness-extraction",
    label: "Extraction provider configuration is ready",
    required: true,
    ok: readiness.extraction.configured,
    detail: readiness.extraction.configured
      ? summarizeExtractionProvider(providerDetails)
      : summarizeExtractionFailure(providerDetails),
    remediation: extractionRemediation(providerDetails)
  },
  {
    key: "provider-readiness-snapshot-consistency",
    label: "Provider readiness snapshot agrees with local preflight analysis",
    required: true,
    ok:
      readiness.transcription.configured === providerDetails.transcriptionReady &&
      readiness.extraction.configured === providerDetails.extractionReady &&
      readiness.ready === (providerDetails.transcriptionReady && providerDetails.extractionReady),
    detail: `Snapshot: ready=${readiness.ready}, transcription=${readiness.transcription.configured}, extraction=${readiness.extraction.configured}`,
    remediation: [
      "If this mismatch persists, inspect apps/backend/src/provider-pipeline.js and dry-run checks for drift."
    ]
  },
  {
    key: "auth-token-map-shape",
    label: "Auth token map is valid when provided",
    required: authValidation.rawProvided,
    ok: authValidation.validWhenProvided,
    detail: authValidation.detail,
    remediation: [
      "Set TRADEFLOW_AUTH_TOKENS to valid JSON: {\"token\":{\"orgId\":\"org-id\",\"userId\":\"user-id\"}}.",
      "Avoid empty objects or invalid JSON for TRADEFLOW_AUTH_TOKENS."
    ]
  },
  {
    key: "auth-token-map-production-requirement",
    label: "Production auth mapping requirement is satisfied",
    required: productionMode,
    ok: !productionMode || authValidation.validForProduction,
    detail: productionMode
      ? authValidation.validForProduction
        ? `Production mode detected; ${authValidation.tokenCount} token mapping(s) are valid.`
        : "Production mode detected; token map is missing or invalid."
      : "Non-production mode; dev token fallback still exists in server behavior.",
    remediation: [
      "Set NODE_ENV=production and provide a non-dev TRADEFLOW_AUTH_TOKENS map before cutover.",
      "Verify at least one production bearer token maps to a concrete orgId."
    ]
  },
  ...timeoutChecks
];

printHeader({
  nowIso,
  nodeEnv: sanitizeString(env.NODE_ENV, 64) || "(unset)",
  productionMode,
  providerStrictMode,
  urlPolicy,
  readiness
});

const summary = printChecks(checks);
printSummary(summary);

if (summary.requiredFailed > 0) {
  process.exitCode = 1;
}

function printHeader({ nowIso, nodeEnv, productionMode, providerStrictMode, urlPolicy, readiness }) {
  console.log("Tradeflow Provider Rollout Dry Run");
  console.log("-----------------------------------");
  console.log(`Timestamp: ${nowIso}`);
  console.log(`NODE_ENV: ${nodeEnv} (production=${productionMode})`);
  console.log(`Provider strict mode: ${providerStrictMode}`);
  console.log(
    `URL policy: strict=${urlPolicy.strictMode}, allowLocalhostHttp=${urlPolicy.allowLocalhostHttp}, allowlistHosts=${urlPolicy.allowedHosts.size}`
  );
  console.log(
    `Readiness snapshot: strictMode=${readiness.strictMode}, ready=${readiness.ready}, transcriptionConfigured=${readiness.transcription.configured}, extractionConfigured=${readiness.extraction.configured}`
  );
  console.log("Network calls: not executed (configuration-only preflight).");
  console.log("");
}

function printChecks(items) {
  let requiredTotal = 0;
  let requiredPassed = 0;
  let requiredFailed = 0;
  let advisoryWarnings = 0;

  for (const check of items) {
    if (check.required) {
      requiredTotal += 1;
    }

    let statusLabel = "PASS";
    if (!check.ok && check.required) {
      statusLabel = "FAIL";
      requiredFailed += 1;
    } else if (!check.ok && !check.required) {
      statusLabel = "WARN";
      advisoryWarnings += 1;
    } else if (check.ok && check.required) {
      requiredPassed += 1;
    }

    if (check.ok && check.required === false) {
      advisoryWarnings += 0;
    }

    console.log(`[${statusLabel}] ${check.label}`);
    if (check.detail) {
      console.log(`  Detail: ${check.detail}`);
    }
    if (!check.ok && Array.isArray(check.remediation)) {
      for (const step of check.remediation) {
        console.log(`  Remediation: ${step}`);
      }
    }
    console.log("");
  }

  return {
    requiredTotal,
    requiredPassed,
    requiredFailed,
    advisoryWarnings
  };
}

function printSummary({ requiredTotal, requiredPassed, requiredFailed, advisoryWarnings }) {
  console.log("Summary");
  console.log("-------");
  console.log(`Required checks passed: ${requiredPassed}/${requiredTotal}`);
  console.log(`Required checks failed: ${requiredFailed}`);
  console.log(`Advisories: ${advisoryWarnings}`);

  if (requiredFailed > 0) {
    console.log("Dry-run result: FAIL");
    console.log("Rollout is not ready. Resolve required failures before live cutover.");
    return;
  }

  if (advisoryWarnings > 0) {
    console.log("Dry-run result: PASS (with advisories)");
    console.log("Required rollout gates passed; review advisories before production cutover.");
    return;
  }

  console.log("Dry-run result: PASS");
  console.log("All required rollout gates passed with no advisories.");
}

function buildTimeoutChecks(currentEnv) {
  const timeoutVars = [
    "TRADEFLOW_DEEPGRAM_TIMEOUT_MS",
    "TRADEFLOW_OPENAI_TIMEOUT_MS",
    "TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS",
    "TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS"
  ];

  return timeoutVars.map((name) => {
    const raw = currentEnv[name];
    if (typeof raw !== "string" || !raw.trim()) {
      return {
        key: `timeout-${name.toLowerCase()}`,
        label: `${name} is unset or uses provider default`,
        required: false,
        ok: true,
        detail: "Using provider pipeline default timeout (20000 ms).",
        remediation: []
      };
    }

    const parsed = Number(raw);
    const valid = Number.isFinite(parsed) && parsed >= 1_000 && parsed <= 180_000;

    return {
      key: `timeout-${name.toLowerCase()}`,
      label: `${name} is within supported range`,
      required: false,
      ok: valid,
      detail: valid
        ? `${name}=${Math.floor(parsed)}`
        : `${name}=${raw} is outside supported range (1000-180000).`,
      remediation: [
        `Set ${name} to an integer between 1000 and 180000 milliseconds.`
      ]
    };
  });
}

function resolveProviderDetails(currentEnv, urlPolicy) {
  const deepgram = evaluateDeepgramProvider(currentEnv, urlPolicy);
  const openai = evaluateOpenAiProvider(currentEnv, urlPolicy);
  const legacyTranscription = evaluateLegacyProvider({
    url: currentEnv.TRADEFLOW_TRANSCRIPTION_PROVIDER_URL,
    name: "TRADEFLOW_TRANSCRIPTION_PROVIDER_URL",
    urlPolicy
  });
  const legacyExtraction = evaluateLegacyProvider({
    url: currentEnv.TRADEFLOW_EXTRACTION_PROVIDER_URL,
    name: "TRADEFLOW_EXTRACTION_PROVIDER_URL",
    urlPolicy
  });

  const transcriptionReady = deepgram.configured || legacyTranscription.configured;
  const extractionReady = openai.configured || legacyExtraction.configured;

  return {
    deepgram,
    openai,
    legacyTranscription,
    legacyExtraction,
    transcriptionReady,
    extractionReady
  };
}

function evaluateDeepgramProvider(currentEnv, urlPolicy) {
  const apiKey = sanitizeString(currentEnv.TRADEFLOW_DEEPGRAM_API_KEY, 2048) || "";
  const endpoint = resolveProviderEndpoint({
    rawUrl: currentEnv.TRADEFLOW_DEEPGRAM_URL,
    defaultUrl: DEEPGRAM_DEFAULT_URL,
    urlPolicy
  });

  const keyPresent = apiKey.length > 0;
  const endpointAccepted = endpoint.length > 0;
  const configured = keyPresent && endpointAccepted;

  return {
    configured,
    keyPresent,
    endpointAccepted,
    endpoint: endpointAccepted ? endpoint : "",
    reason: configured
      ? "configured"
      : keyPresent
        ? "url_rejected_by_policy"
        : "api_key_missing"
  };
}

function evaluateOpenAiProvider(currentEnv, urlPolicy) {
  const apiKey = sanitizeString(currentEnv.TRADEFLOW_OPENAI_API_KEY, 2048) || "";
  const endpoint = resolveProviderEndpoint({
    rawUrl: currentEnv.TRADEFLOW_OPENAI_URL,
    defaultUrl: OPENAI_DEFAULT_URL,
    urlPolicy
  });

  const keyPresent = apiKey.length > 0;
  const endpointAccepted = endpoint.length > 0;
  const configured = keyPresent && endpointAccepted;

  return {
    configured,
    keyPresent,
    endpointAccepted,
    endpoint: endpointAccepted ? endpoint : "",
    reason: configured
      ? "configured"
      : keyPresent
        ? "url_rejected_by_policy"
        : "api_key_missing"
  };
}

function evaluateLegacyProvider({ url, name, urlPolicy }) {
  const rawValue = sanitizeString(url, 2048) || "";
  const endpoint = resolveProviderEndpoint({
    rawUrl: rawValue,
    defaultUrl: "",
    urlPolicy
  });

  const urlPresent = rawValue.length > 0;
  const endpointAccepted = endpoint.length > 0;
  const configured = urlPresent && endpointAccepted;

  return {
    name,
    configured,
    urlPresent,
    endpointAccepted,
    endpoint: endpointAccepted ? endpoint : "",
    reason: configured
      ? "configured"
      : urlPresent
        ? "url_rejected_by_policy"
        : "url_missing"
  };
}

function summarizeTranscriptionProvider(details) {
  if (details.deepgram.configured) {
    return `Deepgram configured (${details.deepgram.endpoint}).`;
  }
  if (details.legacyTranscription.configured) {
    return `Legacy transcription provider configured (${details.legacyTranscription.endpoint}).`;
  }
  return "No transcription provider is configured.";
}

function summarizeExtractionProvider(details) {
  if (details.openai.configured) {
    return `OpenAI configured (${details.openai.endpoint}).`;
  }
  if (details.legacyExtraction.configured) {
    return `Legacy extraction provider configured (${details.legacyExtraction.endpoint}).`;
  }
  return "No extraction provider is configured.";
}

function summarizeTranscriptionFailure(details) {
  const reasons = [];

  if (!details.deepgram.keyPresent) {
    reasons.push("Deepgram API key is missing.");
  } else if (!details.deepgram.endpointAccepted) {
    reasons.push("Deepgram URL was rejected by URL policy.");
  }

  if (!details.legacyTranscription.urlPresent) {
    reasons.push("Legacy transcription URL is missing.");
  } else if (!details.legacyTranscription.endpointAccepted) {
    reasons.push("Legacy transcription URL was rejected by URL policy.");
  }

  return reasons.join(" ");
}

function summarizeExtractionFailure(details) {
  const reasons = [];

  if (!details.openai.keyPresent) {
    reasons.push("OpenAI API key is missing.");
  } else if (!details.openai.endpointAccepted) {
    reasons.push("OpenAI URL was rejected by URL policy.");
  }

  if (!details.legacyExtraction.urlPresent) {
    reasons.push("Legacy extraction URL is missing.");
  } else if (!details.legacyExtraction.endpointAccepted) {
    reasons.push("Legacy extraction URL was rejected by URL policy.");
  }

  return reasons.join(" ");
}

function transcriptionRemediation(details) {
  const steps = [];

  if (!details.deepgram.keyPresent) {
    steps.push("Set TRADEFLOW_DEEPGRAM_API_KEY for primary transcription provider.");
  } else if (!details.deepgram.endpointAccepted) {
    steps.push("Fix TRADEFLOW_DEEPGRAM_URL or URL policy env vars so the endpoint is accepted.");
  }

  if (!details.legacyTranscription.urlPresent) {
    steps.push("Or configure TRADEFLOW_TRANSCRIPTION_PROVIDER_URL as a temporary legacy fallback.");
  } else if (!details.legacyTranscription.endpointAccepted) {
    steps.push("Fix TRADEFLOW_TRANSCRIPTION_PROVIDER_URL so it passes HTTPS/allowlist checks.");
  }

  return steps;
}

function extractionRemediation(details) {
  const steps = [];

  if (!details.openai.keyPresent) {
    steps.push("Set TRADEFLOW_OPENAI_API_KEY for primary extraction provider.");
  } else if (!details.openai.endpointAccepted) {
    steps.push("Fix TRADEFLOW_OPENAI_URL or URL policy env vars so the endpoint is accepted.");
  }

  if (!details.legacyExtraction.urlPresent) {
    steps.push("Or configure TRADEFLOW_EXTRACTION_PROVIDER_URL as a temporary legacy fallback.");
  } else if (!details.legacyExtraction.endpointAccepted) {
    steps.push("Fix TRADEFLOW_EXTRACTION_PROVIDER_URL so it passes HTTPS/allowlist checks.");
  }

  return steps;
}

function validateAuthTokenMap(rawValue, { production }) {
  const raw = typeof rawValue === "string" ? rawValue.trim() : "";
  const rawProvided = raw.length > 0;

  if (!rawProvided) {
    return {
      rawProvided: false,
      validWhenProvided: true,
      validForProduction: false,
      tokenCount: 0,
      detail: production
        ? "TRADEFLOW_AUTH_TOKENS is missing in production mode."
        : "TRADEFLOW_AUTH_TOKENS is not set; backend would use dev-token fallback outside production."
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      rawProvided: true,
      validWhenProvided: false,
      validForProduction: false,
      tokenCount: 0,
      detail: "TRADEFLOW_AUTH_TOKENS is not valid JSON."
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      rawProvided: true,
      validWhenProvided: false,
      validForProduction: false,
      tokenCount: 0,
      detail: "TRADEFLOW_AUTH_TOKENS must be a JSON object."
    };
  }

  const tokens = new Map();

  for (const [token, principalInput] of Object.entries(parsed)) {
    const normalizedToken = sanitizeString(token, 256);
    if (!normalizedToken) {
      continue;
    }

    const principal = normalizePrincipal(principalInput);
    if (!principal) {
      continue;
    }

    tokens.set(normalizedToken, principal);
  }

  if (tokens.size === 0) {
    return {
      rawProvided: true,
      validWhenProvided: false,
      validForProduction: false,
      tokenCount: 0,
      detail: "TRADEFLOW_AUTH_TOKENS parsed but no valid token mappings were found."
    };
  }

  return {
    rawProvided: true,
    validWhenProvided: true,
    validForProduction: true,
    tokenCount: tokens.size,
    detail: `Parsed ${tokens.size} valid auth token mapping(s).`
  };
}

function normalizePrincipal(input) {
  if (typeof input === "string") {
    const orgId = sanitizeString(input, 128);
    if (!orgId) {
      return null;
    }

    return {
      orgId,
      userId: "configured-user"
    };
  }

  if (!input || typeof input !== "object") {
    return null;
  }

  const orgId = sanitizeString(input.orgId, 128);
  const userId = sanitizeString(input.userId, 256) || "configured-user";
  if (!orgId) {
    return null;
  }

  return {
    orgId,
    userId
  };
}

function resolveProviderUrlPolicy(currentEnv) {
  const hostAllowlist = parseHostAllowlist(currentEnv.TRADEFLOW_PROVIDER_ALLOWED_HOSTS);
  return {
    strictMode: parseBooleanEnv(currentEnv.TRADEFLOW_PROVIDER_URL_STRICT_MODE, true),
    // Must match provider-pipeline.js's resolveProviderUrlPolicy default
    // (false) -- this script re-implements the URL policy to preflight it
    // without making real provider calls, and a default that disagrees with
    // the runtime means this dry run's verdict can differ from actual
    // request-time behavior. (Previously defaulted to true here, so an
    // operator who simply left the var unset saw this preflight check fail
    // even though the real backend resolves the safer `false` by default.)
    allowLocalhostHttp: parseBooleanEnv(currentEnv.TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP, false),
    allowedHosts: hostAllowlist.allowedHosts,
    invalidHostEntries: hostAllowlist.invalidEntries
  };
}

function parseHostAllowlist(value) {
  if (typeof value !== "string") {
    return {
      allowedHosts: new Set(),
      invalidEntries: []
    };
  }

  const entries = value.split(/[,\n\r\t ]+/).map((entry) => entry.trim()).filter(Boolean);
  const allowedHosts = new Set();
  const invalidEntries = [];

  for (const entry of entries) {
    const host = normalizeAllowedHost(entry);
    if (host) {
      allowedHosts.add(host);
    } else {
      invalidEntries.push(entry);
    }
  }

  return {
    allowedHosts,
    invalidEntries
  };
}

function normalizeAllowedHost(value) {
  const raw = sanitizeString(value, 512) || "";
  if (!raw) {
    return "";
  }

  const candidate = raw.includes("://") ? raw : `https://${raw}`;
  try {
    return new URL(candidate).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function resolveProviderEndpoint({ rawUrl, defaultUrl, urlPolicy }) {
  const hasExplicitUrl = typeof rawUrl === "string" && rawUrl.trim().length > 0;
  const candidate = hasExplicitUrl ? rawUrl : defaultUrl;
  return sanitizeUrl(candidate, urlPolicy);
}

function sanitizeUrl(value, urlPolicy) {
  if (typeof value !== "string") {
    return "";
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = new URL(trimmed);
    const strictMode = urlPolicy?.strictMode !== false;
    // Matches resolveProviderUrlPolicy's real boolean above; urlPolicy is
    // always built by that function in this script, so this simply avoids a
    // second, independent place where an omitted field would silently flip
    // to "allowed".
    const allowLocalhostHttp = Boolean(urlPolicy?.allowLocalhostHttp);
    const allowedHosts = urlPolicy?.allowedHosts instanceof Set ? urlPolicy.allowedHosts : new Set();

    if (!strictMode) {
      return parsed.toString();
    }

    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    const localhost = isLocalDevHost(hostname);
    const localhostHttpAllowed = protocol === "http:" && localhost && allowLocalhostHttp;

    if (protocol !== "https:" && !localhostHttpAllowed) {
      return "";
    }

    // Matches provider-pipeline.js's runtime check: this preflight
    // previously had no private-IP check at all, so it could report a
    // private-network provider URL as acceptable when the runtime would
    // actually reject it (or vice versa for the localhost-http exception).
    if (isPrivateOrLocalAddress(hostname)) {
      return localhostHttpAllowed ? parsed.toString() : "";
    }

    if (parsed.username || parsed.password) {
      return "";
    }

    if (allowedHosts.size > 0 && !localhost && !allowedHosts.has(hostname)) {
      return "";
    }

    return parsed.toString();
  } catch {
    return "";
  }
}

function isLocalDevHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function isPrivateOrLocalAddress(hostname) {
  if (isLocalDevHost(hostname)) {
    return true;
  }

  if (isPrivateIpv4(hostname)) {
    return true;
  }

  if (isPrivateIpv6(hostname)) {
    return true;
  }

  return false;
}

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return false;
  }

  const octets = parts.map((part) => Number(part));
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  const [a, b] = octets;
  return a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168);
}

function isPrivateIpv6(hostname) {
  const normalized = hostname.toLowerCase();
  return normalized === "::1"
    || normalized.startsWith("fc")
    || normalized.startsWith("fd")
    || normalized.startsWith("fe8")
    || normalized.startsWith("fe9")
    || normalized.startsWith("fea")
    || normalized.startsWith("feb");
}

function parseBooleanEnv(value, defaultValue) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value !== "string") {
    return defaultValue;
  }

  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  return defaultValue;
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

function isProductionNodeEnv(nodeEnv) {
  return sanitizeString(nodeEnv, 64).toLowerCase() === "production";
}
