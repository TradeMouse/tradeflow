import {
  HeuristicAIExtractionAdapter,
  validateAndNormalizeStructuredExtraction,
  validateTranscriptionOutput
} from "../../src/adapters.js";

const DEFAULT_TIMEOUT_MS = 20_000;

export class ProviderRequestError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "ProviderRequestError";
    this.statusCode = statusCode;
  }
}

export function createProviderPipeline({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const transcriptionClient = createRemoteProviderClient({
    fetchImpl,
    url: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_URL,
    apiKey: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY,
    authHeader: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_AUTH_HEADER,
    timeoutMs: env.TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS,
    name: "transcription"
  });

  const extractionClient = createRemoteProviderClient({
    fetchImpl,
    url: env.TRADEFLOW_EXTRACTION_PROVIDER_URL,
    apiKey: env.TRADEFLOW_EXTRACTION_PROVIDER_KEY,
    authHeader: env.TRADEFLOW_EXTRACTION_PROVIDER_AUTH_HEADER,
    timeoutMs: env.TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS,
    name: "extraction"
  });

  const heuristicFallback = new HeuristicAIExtractionAdapter();

  return {
    async transcribe(input = {}) {
      const transcript = sanitizeString(input.transcript, 64_000) || "";
      const audioBase64 = sanitizeString(input.audioBase64, 10_000_000) || "";
      const mimeType = sanitizeString(input.mimeType, 128) || "";

      if (!transcript && !audioBase64) {
        throw new ProviderRequestError(400, "transcript or audioBase64 is required");
      }

      let providerPayload;
      let providerReason = null;

      if (transcriptionClient) {
        try {
          providerPayload = await transcriptionClient({
            transcript,
            audioBase64,
            mimeType,
            orgId: sanitizeString(input.orgId, 128) || ""
          });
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
            reason: "validated_provider_output"
          }
        };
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

      let providerPayload;
      let providerReason = null;

      if (extractionClient) {
        try {
          providerPayload = await extractionClient({
            job,
            transcript,
            orgId: sanitizeString(input.orgId, 128) || ""
          });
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
              reason: "validated_provider_output"
            }
          };
        } catch (error) {
          providerReason = providerReason || reasonFromError(error);
        }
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

function createRemoteProviderClient({
  fetchImpl,
  url,
  apiKey,
  authHeader,
  timeoutMs,
  name
}) {
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const normalizedUrl = sanitizeUrl(url);
  if (!normalizedUrl) {
    return null;
  }

  const token = sanitizeString(apiKey, 2048) || "";
  const authHeaderName = sanitizeHeaderName(authHeader) || "Authorization";
  const timeout = parseTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);

  return async (payload) => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutHandle = controller
      ? setTimeout(() => controller.abort(), timeout)
      : null;

    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json"
    };

    if (token) {
      headers[authHeaderName] = authHeaderName.toLowerCase() === "authorization"
        ? `Bearer ${token}`
        : token;
    }

    try {
      const response = await fetchImpl(normalizedUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined
      });

      if (!response.ok) {
        throw new Error(`${name}_http_${response.status}`);
      }

      const json = await safeJson(response);
      if (json === undefined) {
        throw new Error(`${name}_invalid_json`);
      }

      return json;
    } catch (error) {
      if (error && typeof error === "object" && error.name === "AbortError") {
        throw new Error(`${name}_timeout`);
      }

      throw error;
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  };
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

function normalizeFallbackJob(job, transcript) {
  return {
    customer: {
      name: sanitizeString(job.customer?.name, 256) || "Customer",
      phone: sanitizeString(job.customer?.phone, 128) || "",
      address: sanitizeString(job.customer?.address, 2_000) || ""
    },
    tradeType: sanitizeString(job.tradeType, 128) || "Service",
    laborRate: toFiniteNumber(job.laborRate, 95),
    rawTranscript: transcript
  };
}

function sanitizeUrl(value) {
  if (typeof value !== "string") {
    return "";
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.toString();
  } catch {
    return "";
  }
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
