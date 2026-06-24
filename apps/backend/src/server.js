import { createServer } from "node:http";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createProviderPipeline, ProviderRequestError } from "./provider-pipeline.js";
import { createDeliveryPipeline } from "./delivery-pipeline.js";
import { createBackendObservability, inferRoutePattern } from "./observability.js";
import { JournalBackedJobStore } from "./storage/journal-backed-job-store.js";
import {
  authenticate,
  createSessionStore,
  resolveAuthTokenMap,
  resolveRequestedOrg,
  resolveRequestOrg,
  shouldAllowInsecureDevAuthDefaults
} from "./auth.js";

const DEFAULT_PORT = 4180;
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_FILE = resolve(moduleDirectory, "../data/jobs.json");
const STATUS_SEQUENCE = Object.freeze([
  "draft",
  "recording_added",
  "transcribing",
  "extracting",
  "ready_for_review",
  "approved",
  "customer_signed_off"
]);
const SENSITIVE_JOB_FIELDS = Object.freeze([
  "customer.phone",
  "customer.address",
  "customer.email",
  "rawTranscript"
]);
const ENCRYPTED_VALUE_PREFIX = "enc_v1:";
const REDACTED_SENSITIVE_VALUE = "";
const ALLOWED_STATUS = new Set(STATUS_SEQUENCE);
const requestBodyLimit = readRequestBodyLimit(process.env.TRADEFLOW_REQUEST_BODY_LIMIT_BYTES);
const mediaUploadByteLimit = readMediaUploadLimit(process.env.TRADEFLOW_BACKEND_MEDIA_MAX_UPLOAD_BYTES);
const transcriptPersistenceMode = readTranscriptPersistenceMode(process.env.TRADEFLOW_BACKEND_TRANSCRIPT_POLICY);
const persistenceStrictMode = readBooleanFlag(process.env.TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE);
const customerSignOffPageBaseUrl = sanitizeString(process.env.TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL, 2_000) || "";
const customerSignOffTokenTtlMs = readDurationMs(
  process.env.TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS,
  604_800_000,
  { min: 1, max: 2_592_000_000 }
);
const encryptionKey = readEncryptionKey(process.env.TRADEFLOW_BACKEND_ENCRYPTION_KEY);
const encryptionKeyRing = readEncryptionKeyRing(process.env.TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING);
const decryptionKeys = buildDecryptionKeys({ primaryKey: encryptionKey, keyRing: encryptionKeyRing });

const port = readPort(process.env.TRADEFLOW_BACKEND_PORT ?? process.env.PORT);
const dataFile = resolve(process.env.TRADEFLOW_BACKEND_DATA_FILE || DEFAULT_DATA_FILE);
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
  refreshTtlMs: sessionRefreshTtlMs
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
const observability = createBackendObservability({
  logLevel: process.env.TRADEFLOW_BACKEND_LOG_LEVEL || process.env.TRADEFLOW_LOG_LEVEL || "info"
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

    if (request.method === "GET" && url.pathname === "/health/ready") {
      const readiness = await getStore().getReadinessStatus();
      const providerReadiness = providerPipeline.getReadinessSnapshot();
      const deliveryReadiness = deliveryPipeline.getReadinessSnapshot();
      const persistenceReady = !persistenceStrictMode || readiness.persistence.persisted;
      const providerReady = !providerReadiness.strictMode || providerReadiness.ready;
      const deliveryReady = !deliveryReadiness.strictMode || deliveryReadiness.ready;
      const ready = persistenceReady && providerReady && deliveryReady;
      writeJson(response, ready ? 200 : 503, {
        ready,
        service: "tradeflow-backend",
        time: new Date().toISOString(),
        persistenceStrictMode,
        persistence: readiness.persistence,
        providerReadiness,
        deliveryReadiness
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
        deliveryReadiness
      });
      return;
    }

    const publicCustomerSignOffRoute = parsePublicCustomerSignOffRoute(url.pathname);
    if (publicCustomerSignOffRoute) {
      if (publicCustomerSignOffRoute.action === "lookup") {
        if (request.method !== "GET") {
          writeJson(response, 405, { error: "Method not allowed" });
          return;
        }

        await handlePublicCustomerSignOffLookupRequest(response, {
          token: publicCustomerSignOffRoute.token
        });
        return;
      }

      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await handlePublicCustomerSignOffApprovalRequest(request, response, {
        token: publicCustomerSignOffRoute.token
      });
      return;
    }

    if (url.pathname === "/api/auth/sign-in" || url.pathname === "/api/auth/session/sign-in") {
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

      const accessCode = sanitizeString(payload?.accessCode, 256);
      if (!accessCode) {
        writeJson(response, 422, { error: "Sign-in requires accessCode" });
        return;
      }

      const principal = tokenMap.get(accessCode);
      if (!principal) {
        writeJson(response, 401, { error: "Invalid access code" });
        return;
      }

      const orgResolution = resolveRequestedOrg(request, payload?.orgId, principal.orgId);
      if (!orgResolution.ok) {
        writeJson(response, 403, { error: orgResolution.error });
        return;
      }

      const session = sessionStore.createSession({
        orgId: orgResolution.orgId,
        userId: principal.userId
      });
      writeJson(response, 200, {
        session
      });
      return;
    }

    if (url.pathname === "/api/auth/refresh" || url.pathname === "/api/auth/session/refresh") {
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

      const refreshToken = sanitizeString(payload?.refreshToken, 256);
      if (!refreshToken) {
        writeJson(response, 422, { error: "Refresh requires refreshToken" });
        return;
      }

      const requestedOrgResolution = resolveRequestedOrg(request, payload?.orgId, "");
      if (!requestedOrgResolution.ok) {
        writeJson(response, 403, { error: requestedOrgResolution.error });
        return;
      }

      const refreshResult = sessionStore.refreshSession(refreshToken, {
        expectedOrgId: requestedOrgResolution.orgId
      });
      if (!refreshResult.ok) {
        if (refreshResult.reason === "expired") {
          writeJson(response, 401, { error: "Refresh token expired" });
          return;
        }
        if (refreshResult.reason === "org_mismatch") {
          writeJson(response, 403, { error: "Cross-org access denied" });
          return;
        }
        writeJson(response, 401, { error: "Invalid refresh token" });
        return;
      }

      writeJson(response, 200, {
        session: refreshResult.session
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/metrics") {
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

      writeJson(response, 200, {
        service: "tradeflow-backend",
        time: new Date().toISOString(),
        metrics: observability.snapshot()
      });
      return;
    }

    if (url.pathname === "/api/providers/transcribe") {
      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await handleProviderTranscriptionRequest(request, response, { requestContext });
      return;
    }

    if (url.pathname === "/api/providers/extract") {
      if (request.method !== "POST") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await handleProviderExtractionRequest(request, response, { requestContext });
      return;
    }

    if (url.pathname === "/api/media") {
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

      await handleMediaUploadRequest(request, response, {
        orgId: orgResolution.orgId,
        requestOrigin: resolveRequestOrigin(request)
      });
      return;
    }

    const mediaLookup = parseMediaPath(url.pathname);
    if (mediaLookup) {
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

      if (mediaLookup.orgId !== orgResolution.orgId) {
        writeJson(response, 403, { error: "Cross-org access denied for requested media path" });
        return;
      }

      if (request.method !== "GET") {
        writeJson(response, 405, { error: "Method not allowed" });
        return;
      }

      await handleMediaReadRequest(response, {
        orgId: orgResolution.orgId,
        mediaFileName: mediaLookup.mediaFileName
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
        await handlePublicCustomerSignOffLookupRequest(response, {
          token
        });
        return;
      }

      if (request.method === "POST") {
        await handlePublicCustomerSignOffApprovalRequest(request, response, {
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

      await handlePublicCustomerSignOffApprovalRequest(request, response, {
        token
      });
      return;
    }
    if (url.pathname === "/api/jobs" && request.method === "GET") {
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

      const result = await getStore().listByOrg(orgResolution.orgId);
      writeJson(response, 200, result);
      return;
    }

    const jobSendId = parseJobSendId(url.pathname);
    if (jobSendId) {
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

      await handleJobSendRequest(request, response, {
        orgId: orgResolution.orgId,
        jobId: jobSendId,
        requestContext,
        deliveryPipeline
      });
      return;
    }

    const jobId = parseJobId(url.pathname);
    if (jobId) {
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

        const result = await getStore().upsert(orgResolution.orgId, {
          ...payload,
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
    observability.log("error", "http_unhandled_error", {
      requestId: requestContext.requestId,
      method: requestContext.method,
      route,
      path: requestContext.path,
      orgId: requestContext.orgId,
      error: sanitizeString(error?.message, 240) || "unknown"
    });

    writeJson(response, 500, {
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

server.listen(port, () => {
  observability.log("info", "backend_startup", {
    port,
    baseUrl: `http://localhost:${port}`,
    dataFile,
    storageMode,
    storageLogFile: storageMode === "journal" ? storageLogFile : ""
  });
});

async function handleProviderTranscriptionRequest(request, response, { requestContext } = {}) {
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

  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    writeJson(response, 400, { error: error.message });
    return;
  }

  const providerStartedAt = observability.startTimer();
  if (!providerRequestLimiter.allow({ orgId: orgResolution.orgId, capability: "transcription" })) {
    writeJson(response, 429, {
      error: "Provider transcription rate limit exceeded"
    });
    return;
  }

  try {
    const result = await providerPipeline.transcribe({
      transcript: payload?.transcript,
      audioBase64: payload?.audioBase64,
      mimeType: payload?.mimeType,
      orgId: orgResolution.orgId
    });

    observability.recordProviderCall({
      capability: "transcription",
      usedFallback: Boolean(result?.meta?.usedFallback),
      success: true,
      reason: sanitizeProviderMetricReason(result?.meta?.reason || "validated_provider_output"),
      source: sanitizeProviderMetricSource(result?.meta?.source || "provider"),
      durationMs: observability.elapsedMs(providerStartedAt)
    });

    writeJson(response, 200, result);
  } catch (error) {
    const reason = providerMetricReasonFromError(error);
    observability.recordProviderCall({
      capability: "transcription",
      usedFallback: false,
      success: false,
      reason,
      source: "provider_error",
      durationMs: observability.elapsedMs(providerStartedAt)
    });

    observability.log("warn", "provider_transcription_failed", {
      requestId: requestContext?.requestId || "",
      orgId: orgResolution.orgId,
      reason,
      statusCode: error instanceof ProviderRequestError ? error.statusCode : 502
    });

    handleProviderError(response, error);
  }
}

async function handleProviderExtractionRequest(request, response, { requestContext } = {}) {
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

  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    writeJson(response, 400, { error: error.message });
    return;
  }

  const providerStartedAt = observability.startTimer();
  if (!providerRequestLimiter.allow({ orgId: orgResolution.orgId, capability: "extraction" })) {
    writeJson(response, 429, {
      error: "Provider extraction rate limit exceeded"
    });
    return;
  }

  try {
    const result = await providerPipeline.extract({
      job: payload?.job,
      transcript: payload?.transcript,
      orgId: orgResolution.orgId
    });

    observability.recordProviderCall({
      capability: "extraction",
      usedFallback: Boolean(result?.meta?.usedFallback),
      success: true,
      reason: sanitizeProviderMetricReason(result?.meta?.reason || "validated_provider_output"),
      source: sanitizeProviderMetricSource(result?.meta?.source || "provider"),
      durationMs: observability.elapsedMs(providerStartedAt)
    });

    writeJson(response, 200, result);
  } catch (error) {
    const reason = providerMetricReasonFromError(error);
    observability.recordProviderCall({
      capability: "extraction",
      usedFallback: false,
      success: false,
      reason,
      source: "provider_error",
      durationMs: observability.elapsedMs(providerStartedAt)
    });

    observability.log("warn", "provider_extraction_failed", {
      requestId: requestContext?.requestId || "",
      orgId: orgResolution.orgId,
      reason,
      statusCode: error instanceof ProviderRequestError ? error.statusCode : 502
    });

    handleProviderError(response, error);
  }
}

async function handleMediaUploadRequest(request, response, { orgId, requestOrigin }) {
  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    writeJson(response, 400, { error: error.message });
    return;
  }

  const parsedMedia = parseMediaUploadPayload(payload);
  if (!parsedMedia.ok) {
    writeJson(response, 422, { error: parsedMedia.error });
    return;
  }

  const now = new Date().toISOString();
  const mediaId = createMediaId();
  const mediaFileName = `${mediaId}.${parsedMedia.extension}`;
  const orgMediaDirectory = resolve(mediaDirectory, orgId);
  const mediaPath = resolve(orgMediaDirectory, mediaFileName);
  if (!isWithinDirectory(mediaPath, orgMediaDirectory)) {
    writeJson(response, 500, { error: "Media path resolution failed" });
    return;
  }

  try {
    await mkdir(orgMediaDirectory, { recursive: true });
    await writeFile(mediaPath, parsedMedia.content);
  } catch {
    writeJson(response, 503, { error: "Media upload persistence failed" });
    return;
  }

  const mediaUrl = `${requestOrigin}/api/media/${encodeURIComponent(orgId)}/${encodeURIComponent(mediaFileName)}`;

  writeJson(response, 200, {
    media: {
      id: mediaId,
      orgId,
      url: mediaUrl,
      mimeType: parsedMedia.mimeType,
      fileName: parsedMedia.fileName,
      bytes: parsedMedia.content.length,
      width: parsedMedia.width,
      height: parsedMedia.height,
      createdAt: now
    }
  });
}

async function handleMediaReadRequest(response, { orgId, mediaFileName }) {
  const mediaPath = resolve(mediaDirectory, orgId, mediaFileName);
  const orgMediaDirectory = resolve(mediaDirectory, orgId);
  if (!isWithinDirectory(mediaPath, orgMediaDirectory)) {
    writeJson(response, 404, { error: "Media not found" });
    return;
  }

  let content;
  try {
    content = await readFile(mediaPath);
  } catch {
    writeJson(response, 404, { error: "Media not found" });
    return;
  }

  response.writeHead(200, {
    "Content-Type": mediaMimeTypeFromFileName(mediaFileName),
    "Cache-Control": "private, max-age=86400"
  });
  response.end(content);
}

async function handleJobSendRequest(request, response, { orgId, jobId, requestContext, deliveryPipeline }) {
  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    writeJson(response, 400, { error: error.message });
    return;
  }

  const channel = sanitizeString(payload?.channel, 64);
  const recipient = sanitizeString(payload?.recipient, 512);
  const message = sanitizeString(payload?.message, 4_000) || "";

  if (!channel || !recipient) {
    writeJson(response, 422, {
      error: "Send request requires channel and recipient"
    });
    return;
  }

  const lookupResult = await getStore().findByOrgAndId(orgId, jobId);
  if (!lookupResult.job) {
    writeJson(response, 404, {
      error: "Job not found",
      persistence: lookupResult.persistence
    });
    return;
  }

  if (lookupResult.job.status !== "approved") {
    writeJson(response, 409, {
      error: `Job must be approved before send (current status: ${lookupResult.job.status})`,
      persistence: lookupResult.persistence
    });
    return;
  }

  const idempotencyKey = resolveSendIdempotencyKey(request, payload, {
    jobId,
    channel,
    recipient,
    message
  });
  const existingDelivery = normalizeDelivery(lookupResult.job.delivery);
  const existingAttempt = findDeliveryAttemptByIdempotencyKey(existingDelivery?.attempts, idempotencyKey);
  if (existingAttempt) {
    const replayStatus = resolveDeliveryAttemptResponseStatus(existingAttempt);
    observability.recordSendCall({ success: replayStatus < 400, replayed: true });

    const replayBody = {
      job: lookupResult.job,
      delivery: lookupResult.job.delivery || null,
      idempotency: {
        key: idempotencyKey,
        replayed: true
      },
      persistence: lookupResult.persistence
    };
    if (replayStatus >= 400) {
      replayBody.error = sanitizeString(existingAttempt.error || existingAttempt.lastError, 512) || "Delivery send failed";
    }

    writeJson(response, replayStatus, replayBody);
    return;
  }

  const customerSignOffIssue = createCustomerSignOffIssue({
    requestOrigin: resolveRequestOrigin(request),
    channel
  });
  const now = new Date().toISOString();
  const existingAttempts = Array.isArray(existingDelivery?.attempts) ? existingDelivery.attempts : [];
  const providerResult = await safeSendDelivery(deliveryPipeline, {
    channel,
    recipient,
    message,
    job: lookupResult.job,
    idempotencyKey,
    customerSignOffUrl: customerSignOffIssue.signOffUrl
  });
  const attemptStatus = providerResult.ok ? "sent" : "failed";
  const providerStatusCode = sanitizePositiveInteger(providerResult.statusCode) || (providerResult.ok ? 200 : 502);
  const providerStatus = sanitizeString(providerResult.providerStatus, 64) || (providerResult.ok ? "sent" : "failed");
  const providerMessageId = sanitizeString(providerResult.providerMessageId, 256) || "";
  const providerError = providerResult.ok ? "" : sanitizeString(providerResult.error, 512) || "Delivery send failed";
  const nextAttempt = {
    idempotencyKey,
    attemptId: createDeliveryAttemptId(jobId, idempotencyKey),
    attemptNumber: existingAttempts.length + 1,
    attemptedAt: now,
    channel,
    recipient,
    message,
    status: attemptStatus,
    provider: sanitizeString(providerResult.provider, 64) || "simulated",
    providerStatusCode,
    providerStatus,
    providerMessageId,
    error: providerError,
    lastError: providerError
  };
  const nextDelivery = {
    channel,
    recipient,
    message,
    status: attemptStatus,
    idempotencyKey,
    attemptCount: existingAttempts.length + 1,
    firstAttemptAt: existingDelivery?.firstAttemptAt || now,
    lastAttemptAt: now,
    provider: sanitizeString(providerResult.provider, 64) || "simulated",
    providerStatusCode,
    providerStatus,
    providerMessageId,
    error: providerError,
    lastError: providerError,
    attempts: [...existingAttempts, nextAttempt]
  };
  const nextCustomerSignOff = createCustomerSignOffRecord({
    tokenHash: customerSignOffIssue.tokenHash,
    issuedAt: customerSignOffIssue.issuedAt,
    expiresAt: customerSignOffIssue.expiresAt,
    deliveryChannel: channel
  });

  const saveResult = await getStore().upsert(orgId, {
    ...lookupResult.job,
    customerSignOff: nextCustomerSignOff,
    delivery: nextDelivery
  });

  if (!saveResult.ok) {
    observability.recordSendCall({ success: false, replayed: false });
    observability.log("warn", "send_delivery_persist_failed", {
      requestId: requestContext?.requestId || "",
      orgId,
      jobId,
      reason: sanitizeProviderMetricReason(saveResult.error || "send_persist_failed"),
      statusCode: saveResult.status
    });

    writeJson(response, saveResult.status, {
      error: saveResult.error,
      delivery: nextDelivery,
      idempotency: {
        key: idempotencyKey,
        replayed: false
      },
      customerSignOff: {
        ...nextCustomerSignOff,
        signOffUrl: customerSignOffIssue.signOffUrl
      },
      persistence: saveResult.persistence
    });
    return;
  }

  observability.recordSendCall({ success: providerResult.ok, replayed: false });

  const responseJob = {
    ...saveResult.job,
    customerSignOff: {
      ...(saveResult.job.customerSignOff || {}),
      signOffUrl: customerSignOffIssue.signOffUrl
    }
  };

  if (!providerResult.ok) {
    writeJson(response, providerStatusCode, {
      error: providerError,
      job: responseJob,
      delivery: saveResult.job.delivery || nextDelivery,
      idempotency: {
        key: idempotencyKey,
        replayed: false
      },
      customerSignOff: responseJob.customerSignOff,
      persistence: saveResult.persistence
    });
    return;
  }

  writeJson(response, 200, {
    job: responseJob,
    delivery: saveResult.job.delivery || null,
    idempotency: {
      key: idempotencyKey,
      replayed: false
    },
    customerSignOff: responseJob.customerSignOff,
    persistence: saveResult.persistence
  });
}

async function handlePublicCustomerSignOffLookupRequest(response, { token }) {
  const tokenHash = hashCustomerSignOffToken(token);
  const lookupResult = await getStore().findByCustomerSignOffTokenHash(tokenHash);
  const customerSignOff = normalizeCustomerSignOff(lookupResult.job?.customerSignOff);

  if (!lookupResult.job || !customerSignOff) {
    writeJson(response, 404, { error: "Customer sign-off not found" });
    return;
  }

  const now = new Date().toISOString();
  const viewedCustomerSignOff = customerSignOff.status === "approved" || customerSignOff.viewedAt
    ? customerSignOff
    : {
        ...customerSignOff,
        status: "viewed",
        viewedAt: now,
        updatedAt: now
      };

  if (isCustomerSignOffExpired(viewedCustomerSignOff) && viewedCustomerSignOff.status !== "approved") {
    writeJson(response, 410, {
      error: "Customer sign-off link expired",
      estimate: buildPublicCustomerEstimate(lookupResult.job),
      customerSignOff: buildPublicCustomerSignOffView(viewedCustomerSignOff)
    });
    return;
  }

  writeJson(response, 200, {
    estimate: buildPublicCustomerEstimate(lookupResult.job),
    customerSignOff: buildPublicCustomerSignOffView(viewedCustomerSignOff)
  });
}

async function handlePublicCustomerSignOffApprovalRequest(request, response, { token }) {
  let payload;
  try {
    payload = await readOptionalJsonBody(request);
  } catch (error) {
    writeJson(response, 400, { error: error.message });
    return;
  }

  const tokenHash = hashCustomerSignOffToken(token);
  const lookupResult = await getStore().findByCustomerSignOffTokenHash(tokenHash);
  const customerSignOff = normalizeCustomerSignOff(lookupResult.job?.customerSignOff);

  if (!lookupResult.job || !customerSignOff) {
    writeJson(response, 404, { error: "Customer sign-off not found" });
    return;
  }

  if (customerSignOff.status === "approved" || lookupResult.job.status === "customer_signed_off") {
    writeJson(response, 409, {
      error: "Customer sign-off already completed",
      estimate: buildPublicCustomerEstimate(lookupResult.job),
      customerSignOff: buildPublicCustomerSignOffView(customerSignOff)
    });
    return;
  }

  if (isCustomerSignOffExpired(customerSignOff)) {
    writeJson(response, 410, {
      error: "Customer sign-off link expired",
      estimate: buildPublicCustomerEstimate(lookupResult.job),
      customerSignOff: buildPublicCustomerSignOffView(customerSignOff)
    });
    return;
  }

  const now = new Date().toISOString();
  const approvedByName =
    sanitizeString(payload?.approvedByName, 128)
    || sanitizeString(payload?.name, 128)
    || sanitizeString(lookupResult.job.customer?.name, 128)
    || "Customer";
  const approvalNote = sanitizeString(payload?.approvalNote, 2_000) || "";
  const nextCustomerSignOff = {
    ...customerSignOff,
    status: "approved",
    viewedAt: customerSignOff.viewedAt || now,
    signedOffAt: now,
    approvedAt: now,
    approvedByName,
    approvalNote,
    note: approvalNote,
    updatedAt: now
  };
  const saveResult = await getStore().upsert(lookupResult.orgId, {
    ...lookupResult.job,
    status: "customer_signed_off",
    customerSignOff: nextCustomerSignOff
  });

  if (!saveResult.ok) {
    writeJson(response, saveResult.status, {
      error: saveResult.error,
      estimate: buildPublicCustomerEstimate(lookupResult.job),
      customerSignOff: buildPublicCustomerSignOffView(nextCustomerSignOff),
      persistence: saveResult.persistence
    });
    return;
  }

  writeJson(response, 200, {
    estimate: buildPublicCustomerEstimate(saveResult.job),
    customerSignOff: buildPublicCustomerSignOffView(saveResult.job.customerSignOff),
    persistence: saveResult.persistence
  });
}

function safeSendDelivery(deliveryPipeline, request) {
  if (!deliveryPipeline || typeof deliveryPipeline.send !== "function") {
    return Promise.resolve({
      ok: false,
      provider: request.channel === "sms" ? "twilio" : request.channel === "email" ? "resend" : "simulated",
      channel: request.channel,
      statusCode: 503,
      error: "Delivery pipeline is unavailable",
      providerStatus: "unavailable",
      providerMessageId: ""
    });
  }

  return deliveryPipeline.send(request);
}

function handleProviderError(response, error) {
  if (error instanceof ProviderRequestError) {
    writeJson(response, error.statusCode, {
      error: sanitizeString(error.message, 240) || "Provider request failed"
    });
    return;
  }

  writeJson(response, 502, {
    error: "Provider request failed",
    detail: sanitizeString(error?.message, 240) || "unknown"
  });
}

function providerMetricReasonFromError(error) {
  if (error instanceof ProviderRequestError) {
    return sanitizeProviderMetricReason(error.message || `provider_http_${error.statusCode}`);
  }

  return sanitizeProviderMetricReason(error?.message || "provider_request_failed");
}

function sanitizeProviderMetricReason(value) {
  const normalized = (sanitizeString(value, 160) || "")
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_:/-]/g, "")
    .slice(0, 120);

  return normalized || "unknown";
}

function sanitizeProviderMetricSource(value) {
  const normalized = (sanitizeString(value, 80) || "")
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_:/-]/g, "")
    .slice(0, 80);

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
        reason: "file_read_failed"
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
      } catch {
        try {
          await unlink(temporaryPath);
        } catch {
          // Ignore cleanup failures; primary write error is already tracked.
        }
        return createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed"
        });
      }
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return clone(status);
  }
}

function parseJobId(pathname) {
  const match = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
  if (!match) {
    return null;
  }
  return decodeURIComponent(match[1]);
}

function parseJobSendId(pathname) {
  const match = /^\/api\/jobs\/([^/]+)\/send$/.exec(pathname);
  if (!match) {
    return null;
  }
  return decodeURIComponent(match[1]);
}

function parseMediaPath(pathname) {
  const match = /^\/api\/media\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (!match) {
    return null;
  }

  const orgId = sanitizeOrgId(decodeURIComponent(match[1]));
  const mediaFileName = sanitizeMediaFileName(decodeURIComponent(match[2]));
  if (!orgId || !mediaFileName) {
    return null;
  }

  return {
    orgId,
    mediaFileName
  };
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

function readEncryptionKey(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  if (!normalized) {
    return null;
  }

  return createHash("sha256").update(normalized, "utf8").digest();
}

function readEncryptionKeyRing(value) {
  if (typeof value !== "string") {
    return [];
  }

  const tokens = value.split(/[,\n;\r]+/).map((token) => token.trim()).filter(Boolean);
  const keys = [];

  for (const token of tokens) {
    const key = readEncryptionKey(token);
    if (key) {
      keys.push(key);
    }
  }

  return keys;
}

function buildDecryptionKeys({ primaryKey, keyRing }) {
  if (!primaryKey) {
    return [];
  }

  const keys = [primaryKey];
  const fingerprints = new Set([primaryKey.toString("hex")]);

  if (!Array.isArray(keyRing)) {
    return keys;
  }

  for (const key of keyRing) {
    if (!Buffer.isBuffer(key)) {
      continue;
    }

    const fingerprint = key.toString("hex");
    if (fingerprints.has(fingerprint)) {
      continue;
    }

    fingerprints.add(fingerprint);
    keys.push(key);
  }

  return keys;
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

function encryptSensitiveFieldValue(value, encryptionKey, { aad } = {}) {
  if (typeof value !== "string" || value.length === 0) {
    return value;
  }
  if (!encryptionKey) {
    return value;
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  if (Buffer.isBuffer(aad) && aad.length > 0) {
    cipher.setAAD(aad);
  }
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, encrypted]).toString("base64");
  return `${ENCRYPTED_VALUE_PREFIX}${payload}`;
}

function decryptSensitiveFieldValue(value, { encryptionKey, decryptionKeys, aad }) {
  if (typeof value !== "string" || value.length === 0) {
    return {
      value,
      needsEncryptionRewrite: false,
      encryptedSourceValue: null
    };
  }

  if (!value.startsWith(ENCRYPTED_VALUE_PREFIX)) {
    return {
      value,
      needsEncryptionRewrite: Boolean(encryptionKey && value.length > 0),
      encryptedSourceValue: null
    };
  }

  const keys = Array.isArray(decryptionKeys) ? decryptionKeys : [];
  if (keys.length === 0) {
    return {
      value: REDACTED_SENSITIVE_VALUE,
      needsEncryptionRewrite: false,
      encryptedSourceValue: value
    };
  }

  const encoded = value.slice(ENCRYPTED_VALUE_PREFIX.length);
  const payload = Buffer.from(encoded, "base64");
  if (payload.length < 29) {
    return {
      value: REDACTED_SENSITIVE_VALUE,
      needsEncryptionRewrite: false,
      encryptedSourceValue: value
    };
  }

  const iv = payload.subarray(0, 12);
  const authTag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);

  for (const key of keys) {
    try {
      const decrypted = tryDecryptSensitiveFieldPayload({
        key,
        iv,
        authTag,
        encrypted,
        aad
      });
      const usedLegacyDecryption = decrypted === null;
      const resolved = decrypted ?? tryDecryptSensitiveFieldPayload({
        key,
        iv,
        authTag,
        encrypted
      });
      if (resolved === null) {
        continue;
      }

      const decryptedWithPrimary = Boolean(encryptionKey && Buffer.isBuffer(key) && key.equals(encryptionKey));
      return {
        value: resolved,
        needsEncryptionRewrite: Boolean(encryptionKey && (!decryptedWithPrimary || usedLegacyDecryption)),
        encryptedSourceValue: null
      };
    } catch {
      // Continue trying remaining keys.
    }
  }

  return {
    value: REDACTED_SENSITIVE_VALUE,
    needsEncryptionRewrite: false,
    encryptedSourceValue: value
  };
}

function tryDecryptSensitiveFieldPayload({ key, iv, authTag, encrypted, aad }) {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    if (Buffer.isBuffer(aad) && aad.length > 0) {
      decipher.setAAD(aad);
    }
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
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
    default:
      break;
  }
}

async function readJsonBody(request) {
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
    throw new Error("Request body is required");
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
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

function parsePublicCustomerSignOffRoute(pathname) {
  const approveMatch = /^\/api\/public\/customer-signoffs\/([^/]+)\/approve$/.exec(pathname);
  if (approveMatch) {
    return {
      action: "approve",
      token: sanitizeString(decodeURIComponent(approveMatch[1]), 256) || ""
    };
  }

  const lookupMatch = /^\/api\/public\/customer-signoffs\/([^/]+)$/.exec(pathname);
  if (lookupMatch) {
    return {
      action: "lookup",
      token: sanitizeString(decodeURIComponent(lookupMatch[1]), 256) || ""
    };
  }

  return null;
}

function resolveSendIdempotencyKey(request, payload, { jobId, channel, recipient, message }) {
  const headerKey = sanitizeString(request.headers["idempotency-key"], 256);
  if (headerKey) {
    return headerKey;
  }

  const payloadKey = sanitizeString(payload?.idempotencyKey, 256);
  if (payloadKey) {
    return payloadKey;
  }

  // Fallback key preserves idempotent behavior for duplicate request bodies even without an explicit key.
  return createHash("sha256")
    .update(`${jobId}|${channel}|${recipient}|${message}`, "utf8")
    .digest("hex")
    .slice(0, 48);
}

function createDeliveryAttemptId(jobId, idempotencyKey) {
  return createHash("sha256")
    .update(`${jobId}:${idempotencyKey}`, "utf8")
    .digest("hex")
    .slice(0, 24);
}

function findDeliveryAttemptByIdempotencyKey(attempts, idempotencyKey) {
  if (!Array.isArray(attempts) || !idempotencyKey) {
    return null;
  }

  for (const attempt of attempts) {
    const key = sanitizeString(attempt?.idempotencyKey, 256);
    if (key && key === idempotencyKey) {
      return attempt;
    }
  }

  return null;
}

function resolveDeliveryAttemptResponseStatus(attempt) {
  const status = (sanitizeString(attempt?.status, 64) || "").toLowerCase();
  if (status === "failed") {
    return sanitizePositiveInteger(attempt?.providerStatusCode) || 502;
  }

  return 200;
}

function createCustomerSignOffIssue({ requestOrigin, channel }) {
  const token = createCustomerSignOffToken();
  const issuedAt = new Date().toISOString();
  return {
    token,
    tokenHash: hashCustomerSignOffToken(token),
    issuedAt,
    expiresAt: new Date(Date.now() + customerSignOffTokenTtlMs).toISOString(),
    signOffUrl: buildCustomerSignOffPageUrl({ requestOrigin, token }),
    deliveryChannel: sanitizeString(channel, 64) || ""
  };
}

function createCustomerSignOffToken() {
  return randomBytes(32).toString("base64url");
}

function hashCustomerSignOffToken(token) {
  return createHash("sha256").update(sanitizeString(token, 256) || "", "utf8").digest("hex");
}

function buildCustomerSignOffPageUrl({ requestOrigin, token }) {
  const baseUrl = customerSignOffPageBaseUrl || `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/signoff`;
  const resolved = new URL(baseUrl);
  resolved.searchParams.set("token", token);
  if (!resolved.searchParams.has("api")) {
    resolved.searchParams.set(
      "api",
      `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/api/customer-signoffs`
    );
  }
  return resolved.toString();
}

function createCustomerSignOffRecord({ tokenHash, issuedAt, expiresAt, deliveryChannel }) {
  return {
    tokenHash: sanitizeString(tokenHash, 128) || "",
    issuedAt,
    expiresAt,
    status: "pending",
    viewedAt: "",
    signedOffAt: "",
    approvedAt: "",
    approvedByName: "",
    approvalNote: "",
    note: "",
    updatedAt: issuedAt,
    deliveryChannel: sanitizeString(deliveryChannel, 64) || ""
  };
}

function normalizeCustomerSignOff(value) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const tokenHash = sanitizeString(value.tokenHash, 128);
  const issuedAt = sanitizeString(value.issuedAt, 64) || "";
  const expiresAt = sanitizeString(value.expiresAt, 64);
  if (!tokenHash || !expiresAt) {
    return null;
  }

  const viewedAt = sanitizeString(value.viewedAt, 64) || sanitizeString(value.viewed_at, 64) || "";
  const approvedAt = sanitizeString(value.approvedAt, 64) || sanitizeString(value.approved_at, 64) || "";
  const signedOffAt = sanitizeString(value.signedOffAt, 64) || sanitizeString(value.signed_off_at, 64) || approvedAt;
  const note = sanitizeString(
    value.note
    || value.customerNote
    || value.message
    || value.customerMessage
    || value.approvalNote,
    2_000
  ) || "";

  return {
    tokenHash,
    issuedAt,
    expiresAt,
    status: sanitizeString(value.status, 64) || "pending",
    viewedAt,
    signedOffAt,
    approvedAt,
    approvedByName: sanitizeString(value.approvedByName, 128) || "",
    approvalNote: sanitizeString(value.approvalNote, 2_000) || note,
    note,
    updatedAt: sanitizeString(value.updatedAt, 64) || sanitizeString(value.updated_at, 64) || "",
    deliveryChannel: sanitizeString(value.deliveryChannel, 64) || ""
  };
}

function buildPublicCustomerEstimate(job) {
  const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
  const tradeType = sanitizeString(job?.tradeType, 128) || "estimate";
  const summary = sanitizeString(job?.summary, 16_000) || "Summary unavailable";
  const recommendedFollowUp = sanitizeString(job?.recommendedFollowUp, 16_000) || "";
  const lineItems = Array.isArray(job?.lineItems) ? job.lineItems : [];
  const publicLineItems = [];
  let total = 0;

  for (const item of lineItems) {
    const description = sanitizeString(item?.description, 256) || "";
    const quantity = toFiniteNumber(item?.quantity, NaN);
    const unitPrice = toFiniteNumber(item?.unitPrice, NaN);
    const lineTotal = Number.isFinite(quantity) && Number.isFinite(unitPrice)
      ? roundMoney(quantity * unitPrice)
      : toFiniteNumber(item?.total, NaN);

    if (!description || !Number.isFinite(lineTotal)) {
      continue;
    }

    total = roundMoney(total + lineTotal);
    publicLineItems.push({
      description,
      quantity: Number.isFinite(quantity) ? quantity : null,
      unitPrice: Number.isFinite(unitPrice) ? unitPrice : null,
      total: lineTotal
    });
  }

  return {
    customerName,
    tradeType,
    summary,
    lineItems: publicLineItems,
    total,
    recommendedFollowUp
  };
}

function buildPublicCustomerSignOffView(customerSignOff) {
  return {
    status: sanitizeString(customerSignOff?.status, 64) || "pending",
    issuedAt: sanitizeString(customerSignOff?.issuedAt, 64) || "",
    viewedAt: sanitizeString(customerSignOff?.viewedAt, 64) || "",
    signedOffAt: sanitizeString(customerSignOff?.signedOffAt, 64) || sanitizeString(customerSignOff?.approvedAt, 64) || "",
    expiresAt: sanitizeString(customerSignOff?.expiresAt, 64) || "",
    approvedAt: sanitizeString(customerSignOff?.approvedAt, 64) || "",
    approvedByName: sanitizeString(customerSignOff?.approvedByName, 128) || "",
    approvalNote: sanitizeString(customerSignOff?.approvalNote, 2_000) || sanitizeString(customerSignOff?.note, 2_000) || "",
    note: sanitizeString(customerSignOff?.note, 2_000) || sanitizeString(customerSignOff?.approvalNote, 2_000) || "",
    updatedAt: sanitizeString(customerSignOff?.updatedAt, 64) || "",
    expiredAt: sanitizeString(customerSignOff?.expiredAt, 64) || "",
    deliveryChannel: sanitizeString(customerSignOff?.deliveryChannel, 64) || ""
  };
}

function isCustomerSignOffExpired(customerSignOff, nowMs = Date.now()) {
  const expiryTime = Date.parse(sanitizeString(customerSignOff?.expiresAt, 64) || "");
  if (!Number.isFinite(expiryTime)) {
    return false;
  }

  return nowMs >= expiryTime;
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
  const customerSignOff = normalizeCustomerSignOff(rawJob.customerSignOff);
  const delivery = normalizeDelivery(rawJob.delivery);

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
    delivery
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
  if (!channel || !recipient) {
    return null;
  }

  const attempts = normalizeDeliveryAttempts(value.attempts);
  const latestAttempt = attempts[attempts.length - 1] || null;
  const firstAttemptAt =
    sanitizeString(value.firstAttemptAt, 64) || sanitizeString(attempts[0]?.attemptedAt, 64) || "";
  const lastAttemptAt =
    sanitizeString(value.lastAttemptAt, 64) ||
    sanitizeString(latestAttempt?.attemptedAt, 64) ||
    "";
  const status = sanitizeString(value.status, 64) || sanitizeString(latestAttempt?.status, 64) || "sent";
  const provider =
    sanitizeString(value.provider, 64)
    || sanitizeString(latestAttempt?.provider, 64)
    || "simulated";
  const providerStatusCode =
    sanitizePositiveInteger(value.providerStatusCode)
    || sanitizePositiveInteger(latestAttempt?.providerStatusCode)
    || null;
  const providerStatus =
    sanitizeString(value.providerStatus, 64)
    || sanitizeString(latestAttempt?.providerStatus, 64)
    || (status === "failed" ? "failed" : "sent");
  const providerMessageId =
    sanitizeString(value.providerMessageId, 256)
    || sanitizeString(latestAttempt?.providerMessageId, 256)
    || "";
  const error =
    sanitizeString(value.error, 512)
    || sanitizeString(latestAttempt?.error, 512)
    || "";
  const lastError =
    sanitizeString(value.lastError, 512)
    || sanitizeString(latestAttempt?.lastError, 512)
    || error;

  return {
    channel,
    recipient,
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
    const channel = sanitizeString(item.channel, 64);
    const recipient = sanitizeString(item.recipient, 512);
    const status = sanitizeString(item.status, 64) || "sent";

    if (
      !idempotencyKey ||
      !attemptId ||
      attemptNumber === null ||
      !attemptedAt ||
      !channel ||
      !recipient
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
      lastError: sanitizeString(item.lastError, 512) || sanitizeString(item.error, 512) || ""
    });
  }

  return normalized;
}

function sanitizeScheduleDate(value) {
  const text = sanitizeString(value, 32).trim();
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

function parseMediaUploadPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return {
      ok: false,
      error: "Media upload requires a JSON payload"
    };
  }

  const base64Input = sanitizeString(payload.imageBase64, 20_000_000);
  if (!base64Input) {
    return {
      ok: false,
      error: "Media upload requires imageBase64"
    };
  }

  const extracted = extractBase64Payload(base64Input);
  if (!extracted.base64) {
    return {
      ok: false,
      error: "Media upload imageBase64 must be valid base64 content"
    };
  }

  const mimeType = resolveMediaMimeType(payload.mimeType, extracted.mimeTypeFromDataUrl);
  if (!mimeType) {
    return {
      ok: false,
      error: "Media upload mimeType is unsupported"
    };
  }

  const extension = mediaExtensionForMimeType(mimeType);
  if (!extension) {
    return {
      ok: false,
      error: "Media upload mimeType is unsupported"
    };
  }

  let content;
  try {
    content = Buffer.from(extracted.base64, "base64");
  } catch {
    return {
      ok: false,
      error: "Media upload imageBase64 could not be decoded"
    };
  }

  if (!Buffer.isBuffer(content) || content.length === 0) {
    return {
      ok: false,
      error: "Media upload imageBase64 did not decode to file content"
    };
  }

  if (content.length > mediaUploadByteLimit) {
    return {
      ok: false,
      error: `Media upload exceeds byte limit (${mediaUploadByteLimit})`
    };
  }

  return {
    ok: true,
    mimeType,
    extension,
    fileName: sanitizeMediaOriginalFileName(payload.fileName, extension),
    width: sanitizePositiveInteger(payload.width),
    height: sanitizePositiveInteger(payload.height),
    content
  };
}

function extractBase64Payload(value) {
  const trimmed = sanitizeString(value, 20_000_000);
  if (!trimmed) {
    return {
      base64: null,
      mimeTypeFromDataUrl: null
    };
  }

  const dataUrlMatch = /^data:([a-z0-9./+-]+);base64,(.+)$/i.exec(trimmed);
  const raw = dataUrlMatch ? dataUrlMatch[2] : trimmed;
  const base64 = raw.replace(/\s+/g, "");
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return {
      base64: null,
      mimeTypeFromDataUrl: null
    };
  }

  return {
    base64,
    mimeTypeFromDataUrl: dataUrlMatch ? sanitizeString(dataUrlMatch[1], 128) : null
  };
}

function resolveMediaMimeType(payloadMimeType, dataUrlMimeType) {
  const candidate = sanitizeString(payloadMimeType, 128) || sanitizeString(dataUrlMimeType, 128);
  if (!candidate) {
    return null;
  }

  const normalized = candidate.toLowerCase();
  if (normalized === "image/jpg") {
    return "image/jpeg";
  }

  return mediaExtensionForMimeType(normalized) ? normalized : null;
}

function mediaExtensionForMimeType(mimeType) {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      return null;
  }
}

function mediaMimeTypeFromFileName(fileName) {
  const normalized = sanitizeMediaFileName(fileName);
  if (!normalized) {
    return "application/octet-stream";
  }

  if (normalized.endsWith(".jpg") || normalized.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (normalized.endsWith(".png")) {
    return "image/png";
  }
  if (normalized.endsWith(".webp")) {
    return "image/webp";
  }
  return "application/octet-stream";
}

function sanitizeMediaOriginalFileName(value, extension) {
  const fallback = `upload-${Date.now()}.${extension}`;
  const raw = sanitizeString(value, 256);
  if (!raw) {
    return fallback;
  }

  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 256);

  if (!cleaned) {
    return fallback;
  }

  if (cleaned.toLowerCase().endsWith(`.${extension}`)) {
    return cleaned;
  }

  return `${cleaned}.${extension}`;
}

function sanitizeMediaFileName(value) {
  const raw = sanitizeString(value, 256);
  if (!raw) {
    return null;
  }

  if (raw.includes("/") || raw.includes("\\") || raw.includes("..")) {
    return null;
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw)) {
    return null;
  }

  return raw;
}

function createMediaId() {
  return randomBytes(12).toString("hex");
}

function resolveRequestOrigin(request) {
  const host = sanitizeString(request.headers?.host, 512) || "localhost";
  const forwardedProto = sanitizeString(request.headers?.["x-forwarded-proto"], 32);
  const protocol = sanitizeString(forwardedProto?.split(",")[0], 16)
    || (request.socket?.encrypted ? "https" : "http");

  return `${protocol.toLowerCase()}://${host}`;
}

function isWithinDirectory(targetPath, rootPath) {
  const normalizedTarget = resolve(targetPath).toLowerCase();
  const normalizedRoot = resolve(rootPath).toLowerCase();
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}${sep}`);
}

function sanitizeStatus(value) {
  if (typeof value !== "string") {
    return null;
  }
  return ALLOWED_STATUS.has(value) ? value : null;
}

function sanitizeMoney(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }

  return roundMoney(number);
}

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

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.slice(0, maxLength);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return null;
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

  const previousIndex = STATUS_SEQUENCE.indexOf(previousStatus);
  const nextIndex = STATUS_SEQUENCE.indexOf(nextStatus);

  if (previousIndex === -1 || nextIndex === -1) {
    return false;
  }

  return nextIndex === previousIndex + 1;
}

function createPersistenceStatus({ attempted, persisted, reason }) {
  return {
    attempted: Boolean(attempted),
    persisted: Boolean(persisted),
    degraded: !persisted,
    reason: sanitizeString(reason, 128) || "unknown",
    updatedAt: new Date().toISOString()
  };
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

function setCorsHeaders(response, pathname = "") {
  if (pathname === "/metrics") {
    return;
  }

  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS");
  response.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-tradeflow-org, Idempotency-Key, x-request-id, x-correlation-id, x-tradeflow-request-id, x-tradeflow-client-request-id"
  );
  response.setHeader(
    "Access-Control-Expose-Headers",
    "x-tradeflow-request-id, x-tradeflow-client-request-id"
  );
}

function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(payload));
}

function clone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value));
}

