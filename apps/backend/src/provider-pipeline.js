import {
  HeuristicAIExtractionAdapter,
  validateAndNormalizeStructuredExtraction,
  validateTranscriptionOutput
} from "../../web/src/adapters.js";

const DEFAULT_TIMEOUT_MS = 20_000;
const DEEPGRAM_DEFAULT_URL = "https://api.deepgram.com/v1/listen";
const DEEPGRAM_DEFAULT_MODEL = "nova-3";
const DEEPGRAM_DEFAULT_LANGUAGE = "en";
const OPENAI_DEFAULT_URL = "https://api.openai.com/v1/chat/completions";
const OPENAI_DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_PROVIDER_URL_POLICY = {
  strictMode: true,
  allowLocalhostHttp: false,
  allowedHosts: new Set()
};

const EXTRACTION_RESPONSE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["summary", "lineItems", "recommendedFollowUp", "customerMessage", "customer"],
  properties: {
    summary: { type: "string" },
    lineItems: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "quantity", "unitPrice", "total"],
        properties: {
          description: { type: "string" },
          quantity: { type: "number" },
          unitPrice: { type: "number" },
          total: { type: "number" }
        }
      }
    },
    recommendedFollowUp: { type: "string" },
    customerMessage: { type: "string" },
    customer: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["name", "phone", "address", "email"],
      properties: {
        name: { type: "string" },
        phone: { type: "string" },
        address: { type: "string" },
        email: { type: "string" }
      }
    }
  }
});

export class ProviderRequestError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "ProviderRequestError";
    this.statusCode = statusCode;
  }
}

export function createProviderPipeline({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const strictMode = parseBooleanEnv(env.TRADEFLOW_PROVIDER_STRICT_MODE, false);
  const urlPolicy = resolveProviderUrlPolicy(env);

  const deepgramTranscriptionClient = createDeepgramTranscriptionClient({
    fetchImpl,
    apiKey: env.TRADEFLOW_DEEPGRAM_API_KEY,
    url: env.TRADEFLOW_DEEPGRAM_URL,
    model: env.TRADEFLOW_DEEPGRAM_MODEL,
    language: env.TRADEFLOW_DEEPGRAM_LANGUAGE,
    smartFormat: env.TRADEFLOW_DEEPGRAM_SMART_FORMAT,
    timeoutMs: env.TRADEFLOW_DEEPGRAM_TIMEOUT_MS,
    urlPolicy
  });

  const openAiExtractionClient = createOpenAiExtractionClient({
    fetchImpl,
    apiKey: env.TRADEFLOW_OPENAI_API_KEY,
    url: env.TRADEFLOW_OPENAI_URL,
    model: env.TRADEFLOW_OPENAI_MODEL,
    timeoutMs: env.TRADEFLOW_OPENAI_TIMEOUT_MS,
    urlPolicy
  });

  // Keep legacy generic endpoints as compatibility fallback while migrating.
  const legacyTranscriptionClient = createRemoteProviderClient({
    fetchImpl,
    url: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_URL,
    apiKey: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY,
    authHeader: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_AUTH_HEADER,
    timeoutMs: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS,
    name: "transcription",
    urlPolicy
  });

  const legacyExtractionClient = createRemoteProviderClient({
    fetchImpl,
    url: env.TRADEFLOW_EXTRACTION_PROVIDER_URL,
    apiKey: env.TRADEFLOW_EXTRACTION_PROVIDER_KEY,
    authHeader: env.TRADEFLOW_EXTRACTION_PROVIDER_AUTH_HEADER,
    timeoutMs: env.TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS,
    name: "extraction",
    urlPolicy
  });

  const heuristicFallback = new HeuristicAIExtractionAdapter();
  const hasTranscriptionProvider =
    Boolean(deepgramTranscriptionClient) || Boolean(legacyTranscriptionClient);
  const hasExtractionProvider =
    Boolean(openAiExtractionClient) || Boolean(legacyExtractionClient);

  function getReadinessSnapshot() {
    const transcriptionProviders = {
      deepgram: Boolean(deepgramTranscriptionClient),
      legacy: Boolean(legacyTranscriptionClient)
    };
    const extractionProviders = {
      openai: Boolean(openAiExtractionClient),
      legacy: Boolean(legacyExtractionClient)
    };

    return {
      strictMode,
      ready: hasTranscriptionProvider && hasExtractionProvider,
      transcription: {
        configured: hasTranscriptionProvider,
        providers: transcriptionProviders,
        reason: hasTranscriptionProvider ? "configured" : "provider_configuration_missing"
      },
      extraction: {
        configured: hasExtractionProvider,
        providers: extractionProviders,
        reason: hasExtractionProvider ? "configured" : "provider_configuration_missing"
      }
    };
  }

  return {
    getReadinessSnapshot,

    async transcribe(input = {}) {
      const transcript = sanitizeString(input.transcript, 64_000) || "";
      const audioBase64 = sanitizeString(input.audioBase64, 10_000_000) || "";
      const mimeType = sanitizeString(input.mimeType, 128) || "";

      if (!transcript && !audioBase64) {
        throw new ProviderRequestError(400, "transcript or audioBase64 is required");
      }

      if (strictMode && !hasTranscriptionProvider) {
        throw new ProviderRequestError(
          503,
          "provider strict mode is enabled but transcription provider configuration is missing"
        );
      }

      let providerPayload;
      let providerReason = null;
      let providerName = "";
      let providerAttempted = false;

      if (audioBase64 && deepgramTranscriptionClient) {
        providerAttempted = true;
        try {
          providerPayload = await deepgramTranscriptionClient({
            audioBase64,
            mimeType,
            orgId: sanitizeString(input.orgId, 128) || ""
          });
          providerName = "deepgram";
        } catch (error) {
          providerReason = reasonFromError(error);
        }
      }

      if (providerPayload === undefined && legacyTranscriptionClient) {
        providerAttempted = true;
        try {
          providerPayload = await legacyTranscriptionClient({
            transcript,
            audioBase64,
            mimeType,
            orgId: sanitizeString(input.orgId, 128) || ""
          });
          providerName = "legacy_provider";
        } catch (error) {
          providerReason = reasonFromError(error);
        }
      }

      const validation = validateTranscriptionOutput(providerPayload);
      if (validation.ok) {
        return {
          transcript: validation.value,
          meta: {
            source: "provider",
            usedFallback: false,
            reason: providerName ? `validated_${providerName}_output` : "validated_provider_output"
          }
        };
      }

      if (strictMode) {
        if (!providerAttempted) {
          throw new ProviderRequestError(
            422,
            "strict mode requires provider-callable transcription input"
          );
        }

        throw createStrictProviderFailureError({
          capability: "transcription",
          statusCode: providerPayload === undefined && !providerReason ? 503 : 502,
          providerReason: providerPayload === undefined
            ? providerReason || "provider_unavailable"
            : validation.reason || "provider_output_invalid"
        });
      }

      if (transcript) {
        return {
          transcript,
          meta: {
            source: "transcript_input",
            usedFallback: true,
            reason: providerReason || sanitizeReason(validation.reason || "provider_output_invalid")
          }
        };
      }

      throw new ProviderRequestError(
        422,
        "provider transcription output was invalid and transcript fallback was unavailable"
      );
    },

    async extract(input = {}) {
      const job = input.job;
      if (!job || typeof job !== "object") {
        throw new ProviderRequestError(400, "job is required");
      }

      const transcriptFromInput = sanitizeString(input.transcript, 64_000) || "";
      const transcriptFromJob = sanitizeString(job.rawTranscript, 64_000) || "";
      const transcript = transcriptFromInput || transcriptFromJob;

      if (!transcript) {
        throw new ProviderRequestError(400, "transcript is required");
      }

      if (strictMode && !hasExtractionProvider) {
        throw new ProviderRequestError(
          503,
          "provider strict mode is enabled but extraction provider configuration is missing"
        );
      }

      let providerPayload;
      let providerReason = null;
      let providerName = "";
      let providerAttempted = false;

      if (openAiExtractionClient) {
        providerAttempted = true;
        try {
          providerPayload = await openAiExtractionClient({
            job,
            transcript,
            orgId: sanitizeString(input.orgId, 128) || ""
          });
          providerName = "openai";
        } catch (error) {
          providerReason = reasonFromError(error);
        }
      }

      if (providerPayload === undefined && legacyExtractionClient) {
        providerAttempted = true;
        try {
          providerPayload = await legacyExtractionClient({
            job,
            transcript,
            orgId: sanitizeString(input.orgId, 128) || ""
          });
          providerName = "legacy_provider";
        } catch (error) {
          providerReason = reasonFromError(error);
        }
      }

      const extractionCandidate = unwrapExtractionPayload(providerPayload);
      if (extractionCandidate !== undefined) {
        try {
          return {
            extraction: validateAndNormalizeStructuredExtraction(extractionCandidate),
            meta: {
              source: "provider",
              usedFallback: false,
              reason: providerName ? `validated_${providerName}_output` : "validated_provider_output"
            }
          };
        } catch (error) {
          providerReason = providerReason || reasonFromError(error);
        }
      }

      if (strictMode) {
        if (!providerAttempted) {
          throw new ProviderRequestError(503, "strict mode extraction provider was unavailable");
        }

        throw createStrictProviderFailureError({
          capability: "extraction",
          statusCode: extractionCandidate === undefined && !providerReason ? 503 : 502,
          providerReason: extractionCandidate === undefined
            ? providerReason || "provider_unavailable"
            : providerReason || "provider_output_invalid"
        });
      }

      const fallbackJob = normalizeFallbackJob(job, transcript);
      const extraction = await heuristicFallback.extract({
        job: fallbackJob,
        transcript
      });

      return {
        extraction,
        meta: {
          source: "heuristic_fallback",
          usedFallback: true,
          reason: providerReason || "provider_unavailable"
        }
      };
    }
  };
}

function createDeepgramTranscriptionClient({
  fetchImpl,
  apiKey,
  url,
  model,
  language,
  smartFormat,
  timeoutMs,
  urlPolicy
}) {
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const key = sanitizeString(apiKey, 2048) || "";
  if (!key) {
    return null;
  }

  const endpoint = resolveProviderEndpoint({
    rawUrl: url,
    defaultUrl: DEEPGRAM_DEFAULT_URL,
    urlPolicy
  });
  if (!endpoint) {
    return null;
  }
  const resolvedModel = sanitizeString(model, 128) || DEEPGRAM_DEFAULT_MODEL;
  const resolvedLanguage = sanitizeString(language, 64) || DEEPGRAM_DEFAULT_LANGUAGE;
  const resolvedSmartFormat = parseBooleanEnv(smartFormat, true);
  const timeout = parseTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);

  return async ({ audioBase64, mimeType }) => {
    const audioBuffer = decodeBase64Audio(audioBase64);
    if (!audioBuffer || audioBuffer.length === 0) {
      throw new Error("deepgram_audio_missing");
    }

    const requestUrl = new URL(endpoint);
    requestUrl.searchParams.set("model", resolvedModel);
    requestUrl.searchParams.set("smart_format", String(resolvedSmartFormat));
    if (resolvedLanguage) {
      requestUrl.searchParams.set("language", resolvedLanguage);
    }

    const response = await fetchWithTimeout({
      fetchImpl,
      timeout,
      url: requestUrl.toString(),
      init: {
        method: "POST",
        headers: {
          "Authorization": `Token ${key}`,
          "Content-Type": sanitizeMimeType(mimeType) || "audio/wav"
        },
        body: audioBuffer
      },
      timeoutLabel: "deepgram_timeout"
    });

    if (!response.ok) {
      throw new Error(`deepgram_http_${response.status}`);
    }

    const json = await safeJson(response);
    if (!json || typeof json !== "object") {
      throw new Error("deepgram_invalid_json");
    }

    const transcript = extractDeepgramTranscript(json);
    if (!transcript) {
      throw new Error("deepgram_empty_transcript");
    }

    return { transcript };
  };
}

function createOpenAiExtractionClient({
  fetchImpl,
  apiKey,
  url,
  model,
  timeoutMs,
  urlPolicy
}) {
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const key = sanitizeString(apiKey, 2048) || "";
  if (!key) {
    return null;
  }

  const endpoint = resolveProviderEndpoint({
    rawUrl: url,
    defaultUrl: OPENAI_DEFAULT_URL,
    urlPolicy
  });
  if (!endpoint) {
    return null;
  }
  const resolvedModel = sanitizeString(model, 128) || OPENAI_DEFAULT_MODEL;
  const timeout = parseTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);

  return async ({ job, transcript, orgId }) => {
    const payload = {
      model: resolvedModel,
      temperature: 0,
      messages: buildOpenAiMessages({ job, transcript, orgId }),
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "tradeflow_extraction",
          strict: true,
          schema: EXTRACTION_RESPONSE_SCHEMA
        }
      }
    };

    const response = await fetchWithTimeout({
      fetchImpl,
      timeout,
      url: endpoint,
      init: {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key}`,
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify(payload)
      },
      timeoutLabel: "openai_timeout"
    });

    if (!response.ok) {
      throw new Error(`openai_http_${response.status}`);
    }

    const json = await safeJson(response);
    if (!json || typeof json !== "object") {
      throw new Error("openai_invalid_json");
    }

    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("openai_empty_content");
    }

    try {
      return JSON.parse(content);
    } catch {
      throw new Error("openai_content_not_json");
    }
  };
}

function createRemoteProviderClient({
  fetchImpl,
  url,
  apiKey,
  authHeader,
  timeoutMs,
  name,
  urlPolicy
}) {
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const normalizedUrl = resolveProviderEndpoint({
    rawUrl: url,
    defaultUrl: "",
    urlPolicy
  });
  if (!normalizedUrl) {
    return null;
  }

  const token = sanitizeString(apiKey, 2048) || "";
  const authHeaderName = sanitizeHeaderName(authHeader) || "Authorization";
  const timeout = parseTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);

  return async (payload) => {
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json"
    };

    if (token) {
      headers[authHeaderName] = authHeaderName.toLowerCase() === "authorization"
        ? `Bearer ${token}`
        : token;
    }

    const response = await fetchWithTimeout({
      fetchImpl,
      timeout,
      url: normalizedUrl,
      init: {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      },
      timeoutLabel: `${name}_timeout`
    });

    if (!response.ok) {
      throw new Error(`${name}_http_${response.status}`);
    }

    const json = await safeJson(response);
    if (json === undefined) {
      throw new Error(`${name}_invalid_json`);
    }

    return json;
  };
}

async function fetchWithTimeout({ fetchImpl, timeout, url, init, timeoutLabel }) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutHandle = controller
    ? setTimeout(() => controller.abort(), timeout)
    : null;

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller ? controller.signal : undefined
    });
  } catch (error) {
    if (error && typeof error === "object" && error.name === "AbortError") {
      throw new Error(timeoutLabel || "request_timeout");
    }

    throw error;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

function unwrapExtractionPayload(payload) {
  if (payload === undefined || payload === null) {
    return undefined;
  }

  if (typeof payload === "object" && !Array.isArray(payload) && payload.extraction) {
    return payload.extraction;
  }

  return payload;
}

function buildOpenAiMessages({ job, transcript, orgId }) {
  const customer = {
    name: sanitizeString(job?.customer?.name, 256) || "",
    phone: sanitizeString(job?.customer?.phone, 128) || "",
    address: sanitizeString(job?.customer?.address, 2_000) || "",
    email: sanitizeString(job?.customer?.email, 512) || ""
  };
  const customerName = customer.name || "Customer";
  const tradeType = sanitizeString(job?.tradeType, 128) || "Service";
  const laborRate = toFiniteNumber(job?.laborRate, 0);

  const context = {
    orgId: sanitizeString(orgId, 128) || "",
    customerName,
    customer,
    tradeType,
    laborRate,
    transcript
  };

  return [
    {
      role: "system",
      content: [
        "You convert field-service job transcripts into structured estimate/invoice drafts.",
        "Return only JSON that matches the supplied schema.",
        "Line item totals should be implied by quantity * unitPrice; do not hallucinate fields.",
        "If the transcript states customer details, include a customer object with name, phone, address, and email fields. If no customer details are stated, return customer as null. If some customer fields are unknown, use empty strings instead of omitting required keys."
      ].join(" ")
    },
    {
      role: "user",
      content: JSON.stringify(context)
    }
  ];
}

function extractDeepgramTranscript(payload) {
  return sanitizeString(findDeepgramTranscriptCandidate(payload), 64_000) || "";
}

function findDeepgramTranscriptCandidate(value, visited = new Set()) {
  if (!value || typeof value !== "object") {
    return "";
  }

  if (visited.has(value)) {
    return "";
  }
  visited.add(value);

  if (typeof value.transcript === "string" && value.transcript.trim()) {
    return value.transcript;
  }

  const wordTranscript = joinDeepgramWordTranscript(value.words);
  if (wordTranscript) {
    return wordTranscript;
  }

  if (Array.isArray(value.alternatives)) {
    for (const alternative of value.alternatives) {
      const candidate = findDeepgramTranscriptCandidate(alternative, visited);
      if (candidate) {
        return candidate;
      }
    }
  }

  if (Array.isArray(value.channels)) {
    for (const channel of value.channels) {
      const candidate = findDeepgramTranscriptCandidate(channel, visited);
      if (candidate) {
        return candidate;
      }
    }
  }

  if (Array.isArray(value.utterances)) {
    for (const utterance of value.utterances) {
      const candidate = findDeepgramTranscriptCandidate(utterance, visited);
      if (candidate) {
        return candidate;
      }
    }
  }

  for (const nestedValue of Object.values(value)) {
    if (!nestedValue || typeof nestedValue !== "object") {
      continue;
    }

    const candidate = findDeepgramTranscriptCandidate(nestedValue, visited);
    if (candidate) {
      return candidate;
    }
  }

  return "";
}

function joinDeepgramWordTranscript(words) {
  if (!Array.isArray(words) || words.length === 0) {
    return "";
  }

  const spokenWords = [];
  for (const word of words) {
    const token = sanitizeString(word?.word, 256);
    if (token) {
      spokenWords.push(token);
    }
  }

  return spokenWords.join(" ").trim();
}

function decodeBase64Audio(value) {
  const base64 = sanitizeString(value, 12_000_000) || "";
  if (!base64) {
    return null;
  }

  const compact = base64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(compact)) {
    return null;
  }

  try {
    return Buffer.from(compact, "base64");
  } catch {
    return null;
  }
}

function sanitizeMimeType(value) {
  const normalized = sanitizeString(value, 128) || "";
  if (!normalized) {
    return "";
  }

  if (!/^[a-z]+\/[a-z0-9.+-]+$/i.test(normalized)) {
    return "";
  }

  const mimeType = normalized.toLowerCase();
  if (mimeType === "audio/m4a" || mimeType === "audio/x-m4a") {
    return "audio/mp4";
  }

  return mimeType;
}

function normalizeFallbackJob(job, transcript) {
  return {
    customer: {
      name: sanitizeString(job.customer?.name, 256) || "Customer",
      phone: sanitizeString(job.customer?.phone, 128) || "",
      address: sanitizeString(job.customer?.address, 2_000) || "",
      email: sanitizeString(job.customer?.email, 512) || ""
    },
    tradeType: sanitizeString(job.tradeType, 128) || "Service",
    laborRate: toFiniteNumber(job.laborRate, 95),
    rawTranscript: transcript
  };
}

function resolveProviderEndpoint({ rawUrl, defaultUrl, urlPolicy }) {
  const hasExplicitUrl = typeof rawUrl === "string" && rawUrl.trim().length > 0;
  const candidate = hasExplicitUrl ? rawUrl : defaultUrl;
  return sanitizeUrl(candidate, urlPolicy);
}

function sanitizeUrl(value, urlPolicy = DEFAULT_PROVIDER_URL_POLICY) {
  if (typeof value !== "string") {
    return "";
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = new URL(trimmed);
    const policy = normalizeUrlPolicy(urlPolicy);
    if (!policy.strictMode) {
      return parsed.toString();
    }

    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    const isLocalhost = isLocalDevHost(hostname);
    const isLocalhostHttp = protocol === "http:" && isLocalhost && policy.allowLocalhostHttp;
    if (protocol !== "https:" && !isLocalhostHttp) {
      return "";
    }

    if (isPrivateOrLocalAddress(hostname)) {
      return isLocalhostHttp ? parsed.toString() : "";
    }

    if (parsed.username || parsed.password) {
      return "";
    }

    if (policy.allowedHosts.size > 0 && !isLocalhost && !policy.allowedHosts.has(hostname)) {
      return "";
    }

    return parsed.toString();
  } catch {
    return "";
  }
}

function resolveProviderUrlPolicy(env) {
  return normalizeUrlPolicy({
    strictMode: parseBooleanEnv(env?.TRADEFLOW_PROVIDER_URL_STRICT_MODE, true),
    allowLocalhostHttp: parseBooleanEnv(env?.TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP, false),
    allowedHosts: parseHostAllowlist(env?.TRADEFLOW_PROVIDER_ALLOWED_HOSTS)
  });
}

function normalizeUrlPolicy(policy) {
  const source = policy && typeof policy === "object" ? policy : DEFAULT_PROVIDER_URL_POLICY;
  return {
    strictMode: source.strictMode !== false,
    // Default to the safer value (false) when the field is simply omitted, rather
    // than silently flipping an unset value to true. resolveProviderUrlPolicy
    // already resolves an explicit boolean from env, so this fallback previously
    // only mattered for callers that construct a partial policy object — but it
    // meant the *effective* default depended on which entry point built the
    // policy, contradicting both README.md and .env.example's stated default.
    allowLocalhostHttp: Boolean(source.allowLocalhostHttp),
    allowedHosts: source.allowedHosts instanceof Set ? source.allowedHosts : new Set()
  };
}

function parseHostAllowlist(value) {
  if (typeof value !== "string") {
    return new Set();
  }

  const entries = value.split(/[,\n\r\t ]+/);
  const allowedHosts = new Set();
  for (const entry of entries) {
    const host = normalizeAllowedHost(entry);
    if (host) {
      allowedHosts.add(host);
    }
  }

  return allowedHosts;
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

function isLocalDevHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function sanitizeHeaderName(value) {
  if (typeof value !== "string") {
    return "";
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  return /^[A-Za-z0-9-]+$/.test(trimmed) ? trimmed : "";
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

function parseTimeout(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1_000 || parsed > 180_000) {
    return fallback;
  }
  return Math.floor(parsed);
}

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.slice(0, maxLength);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }

  return "";
}

function toFiniteNumber(value, fallback) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }

  return Math.round(number * 100) / 100;
}

function reasonFromError(error) {
  return sanitizeReason(error?.message || "provider_error");
}

function createStrictProviderFailureError({ capability, statusCode, providerReason }) {
  const reason = sanitizeReason(providerReason || "provider_error");
  const message = `${capability} provider request failed in strict mode: ${reason}`;
  return new ProviderRequestError(statusCode, message);
}

function sanitizeReason(value) {
  if (typeof value !== "string") {
    return "provider_error";
  }

  const normalized = value
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 80);

  return normalized || "provider_error";
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

