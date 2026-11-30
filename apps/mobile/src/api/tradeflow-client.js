import { sanitizeString } from "../utils/sanitize.js";

import { normalizeSessionAuth, resolveSessionOrgId } from "../utils/session-auth.js";
import { parseBootstrapAccessCode } from "../utils/bootstrap-access-code.js";
import { recordApiBreadcrumb } from "../telemetry/crash-reporting.js";
import { applyVoiceEditInstructions, summarizeVoiceEditChanges } from "../jobs/job-editing.js";

class ApiError extends Error {
  constructor(message, status, { responsePayload = null, responseDetail = "" } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.approvedJob = null;
    this.responsePayload = responsePayload;
    this.responseDetail = sanitizeString(responseDetail, "");
  }
}

const CAPTURE_PROCESSING_STATUS_SEQUENCE = Object.freeze([
  "draft",
  "recording_added",
  "transcribing",
  "extracting",
  "ready_for_review"
]);
const CAPTURE_PROCESSING_STATUSES = new Set(CAPTURE_PROCESSING_STATUS_SEQUENCE);

const ANDROID_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function resolveRuntimePlatform(config) {
  return sanitizeString(config?.runtimePlatform || config?.platform, "").toLowerCase();
}

function resolveDefaultRuntimeBaseUrl(runtimePlatform) {
  return runtimePlatform === "android"
    ? "http://10.0.2.2:4180"
    : "http://localhost:4180";
}

function resolveApiRoutePattern(path) {
  const normalizedPath = sanitizeString(path, "");
  if (normalizedPath === "/health") {
    return "/health";
  }
  if (normalizedPath === "/api/jobs") {
    return "/api/jobs";
  }
  if (/^\/api\/jobs\/[^/]+\/send$/.test(normalizedPath)) {
    return "/api/jobs/:id/send";
  }
  if (/^\/api\/jobs\/[^/]+$/.test(normalizedPath)) {
    return "/api/jobs/:id";
  }
  if (normalizedPath === "/api/media") {
    return "/api/media";
  }
  if (normalizedPath === "/api/providers/transcribe") {
    return "/api/providers/transcribe";
  }
  if (normalizedPath === "/api/providers/extract") {
    return "/api/providers/extract";
  }
  if (normalizedPath === "/api/auth/session/sign-in") {
    return "/api/auth/session/sign-in";
  }
  if (normalizedPath === "/api/auth/session/refresh") {
    return "/api/auth/session/refresh";
  }

  const fallbackSegments = normalizedPath
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      if (/^[0-9]+$/.test(segment) || /^[0-9a-fA-F-]{8,}$/.test(segment)) {
        return ":id";
      }

      return segment.replace(/[^a-zA-Z0-9._:-]/g, "_");
    });

  const fallbackPattern = `/${fallbackSegments.join("/")}`.replace(/\/+/g, "/");
  return fallbackPattern.slice(0, 160) || "/request";
}

function buildClientRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const randomSuffix = Math.random().toString(16).slice(2);
  return `client-${Date.now()}-${randomSuffix}`;
}

export function createTradeflowClient(config) {
  const runtimePlatform = resolveRuntimePlatform(config);
  const baseUrl = normalizeBaseUrl(config?.baseUrl || resolveDefaultRuntimeBaseUrl(runtimePlatform), runtimePlatform);
  const fallbackAuthToken = sanitizeString(config?.authToken, "");
  const orgId = sanitizeString(config?.orgId || "org-demo", "org-demo");
  const defaultLaborRate = normalizeLaborRate(config?.defaultLaborRate);
  const transportGuard = resolveTransportGuard(baseUrl);
  const onSessionAuthChanged = typeof config?.onSessionAuthChanged === "function"
    ? config.onSessionAuthChanged
    : null;
  let sessionAuth = normalizeSessionAuth(config?.sessionAuth);
  let sessionAuthRequired = Boolean(sessionAuth);
  let refreshInFlight = null;

  async function request(path, options = {}) {
    const requestMethod = options.method || "GET";
    const routePattern = resolveApiRoutePattern(path);
    const clientRequestId = buildClientRequestId();
    if (!transportGuard.ok) {
      void recordApiBreadcrumb({
        routePattern,
        method: requestMethod,
        outcome: "blocked",
        status: 400,
        clientRequestId
      });
      throw new ApiError(transportGuard.error, 400);
    }

    const includeAuth = options.includeAuth !== false;
    const hasOrgOverride = Object.prototype.hasOwnProperty.call(options, "orgIdOverride");
    const resolvedOrgId = hasOrgOverride
      ? sanitizeString(options.orgIdOverride, "")
      : (resolveSessionOrgId(sessionAuth, orgId) || orgId);
    const bearerToken = sanitizeString(options.authTokenOverride, "") || resolveAuthToken();
    const usingSessionToken = includeAuth && isCurrentSessionAccessToken(bearerToken);
    if (includeAuth && !bearerToken) {
      void recordApiBreadcrumb({
        routePattern,
        method: requestMethod,
        outcome: "blocked",
        status: 401,
        clientRequestId
      });
      throw new ApiError("Session expired. Please sign in again.", 401);
    }

    void recordApiBreadcrumb({
      routePattern,
      method: requestMethod,
      outcome: "start",
      clientRequestId
    });

    let response;
    let payload;
    try {
      ({ response, payload } = await sendRequest(path, {
        method: requestMethod,
        body: options.body,
        headers: options.headers || {},
        includeAuth,
        bearerToken,
        resolvedOrgId,
        clientRequestId
      }));
    } catch (error) {
      void recordApiBreadcrumb({
        routePattern,
        method: requestMethod,
        outcome: "network_error",
        clientRequestId
      });
      throw error;
    }

    const serverRequestId = sanitizeString(response?.headers?.get?.("x-tradeflow-request-id"), "");

    void recordApiBreadcrumb({
      routePattern,
      method: requestMethod,
      status: response?.status,
      outcome: response?.ok ? "ok" : "error",
      requestId: serverRequestId,
      clientRequestId
    });

    if (!response.ok) {
      if (
        includeAuth
        && usingSessionToken
        && !options._sessionAuthFallbackRetried
        && fallbackAuthToken
        && isCrossOrgAccessDeniedError(payload)
      ) {
        return request(path, {
          ...options,
          _sessionAuthFallbackRetried: true,
          authTokenOverride: fallbackAuthToken
        });
      }

      if (
        shouldAttemptSessionRefresh({
          path,
          options,
          includeAuth,
          usingSessionToken,
          response,
          payload
        })
      ) {
        await refreshSessionAuth(resolvedOrgId);
        return request(path, {
          ...options,
          _sessionRefreshRetried: true,
          authTokenOverride: sanitizeString(sessionAuth?.accessToken, "")
        });
      }
      throw new ApiError(resolveErrorMessage(payload, response.status), response.status, {
        responsePayload: payload,
        responseDetail: resolveResponseDetail(payload)
      });
    }

    return payload;
  }

  return {
    getSessionAuth: () => (sessionAuth ? { ...sessionAuth } : null),
    setSessionAuth: (nextSessionAuth) => {
      return applySessionAuth(nextSessionAuth);
    },
    clearSessionAuth: () => {
      return clearSessionAuthState();
    },
    clearOrgData: async () => {
      return request("/api/orgs/data", {
        method: "DELETE"
      });
    },
    signInWithAccessCode: async ({ accessCode, orgId: signInOrgId } = {}) => {
      const normalizedAccessCode = parseBootstrapAccessCode(accessCode);
      if (!normalizedAccessCode) {
        throw new ApiError("Sign-in requires access code.", 422);
      }

      // Access codes resolve their own org. Only send an explicit orgId when the
      // caller provides one — otherwise managed default org-demo causes Cross-org 403.
      const explicitOrgId = sanitizeString(signInOrgId, "");
      const signInBody = { accessCode: normalizedAccessCode };
      if (explicitOrgId) {
        signInBody.orgId = explicitOrgId;
      }

      const sessionPayload = await request("/api/auth/session/sign-in", {
        method: "POST",
        includeAuth: false,
        orgIdOverride: explicitOrgId,
        body: signInBody
      });

      const rawSession = sessionPayload?.sessionAuth
        || sessionPayload?.session
        || sessionPayload?.auth?.session
        || null;
      const nextSessionAuth = normalizeSessionAuth(rawSession);

      if (!nextSessionAuth) {
        throw new ApiError("Session sign-in response did not include access token.", 502);
      }

      if (!nextSessionAuth.orgId) {
        const sessionOrgId = sanitizeString(rawSession?.orgId, "");
        if (sessionOrgId) {
          nextSessionAuth.orgId = sessionOrgId;
        }
      }

      applySessionAuth(nextSessionAuth);
      return {
        sessionAuth: { ...nextSessionAuth },
        orgId: sanitizeString(nextSessionAuth.orgId, "")
      };
    },
    startFreePilotSignup: async ({ orgName, email } = {}) => {
      const body = {
        orgName: sanitizeString(orgName, ""),
        email: sanitizeString(email, "")
      };
      return request("/api/billing/signup/start", {
        method: "POST",
        includeAuth: false,
        orgIdOverride: "",
        body
      });
    },
    confirmFreePilotSignup: async ({ pendingSignupId, code } = {}) => {
      const body = {
        pendingSignupId: sanitizeString(pendingSignupId, ""),
        code: sanitizeString(code, "")
      };
      return request("/api/billing/signup/confirm", {
        method: "POST",
        includeAuth: false,
        orgIdOverride: "",
        body
      });
    },
    listJobs: async () => {
      const payload = await request("/api/jobs");
      return Array.isArray(payload?.jobs) ? payload.jobs : [];
    },
    getJob: async (jobId) => request(`/api/jobs/${encodeURIComponent(jobId)}`),
    saveJob: async (job) => request(`/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "PUT",
      body: job
    }),
    uploadMedia: async ({ imageBase64, mimeType, fileName, width, height } = {}) => {
      const payload = await request("/api/media", {
        method: "POST",
        body: {
          imageBase64: sanitizeString(imageBase64, ""),
          mimeType: sanitizeString(mimeType, ""),
          fileName: sanitizeString(fileName, ""),
          width: Number.isFinite(Number(width)) ? Number(width) : undefined,
          height: Number.isFinite(Number(height)) ? Number(height) : undefined
        }
      });

      if (!payload?.media || typeof payload.media !== "object") {
        throw new ApiError("Media upload response did not include media metadata.", 502);
      }

      const mediaUrl = sanitizeString(payload.media.url, "");
      if (!mediaUrl) {
        throw new ApiError("Media upload response did not include media URL.", 502);
      }

      return payload.media;
    },
    validateConnection: async () => {
      const health = await request("/health");
      const jobsPayload = await request("/api/jobs");
      const jobCount = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs.length : 0;
      return { health, jobCount };
    },
    approveAndSend: async (job, customerMessage) => {
      const payload = {
        ...job,
        customerMessage: typeof customerMessage === "string" ? customerMessage : job.customerMessage,
        status: "approved"
      };
      const approvePayload = await request(`/api/jobs/${encodeURIComponent(job.id)}`, {
        method: "PUT",
        body: payload
      });

      const approvedJob = approvePayload?.job;
      if (!approvedJob) {
        throw new ApiError("Missing approved job payload from backend.", 500);
      }

      try {
        const deliveryTargets = resolveDeliveryTargets(approvedJob);
        const idempotencyKey = buildSendIdempotencyKey(
          approvedJob,
          approvedJob.customerMessage,
          deliveryTargets
        );
        const primaryTarget = deliveryTargets[0];
        return await request(`/api/jobs/${encodeURIComponent(approvedJob.id)}/send`, {
          method: "POST",
          headers: {
            "Idempotency-Key": idempotencyKey
          },
          body: {
            channel: primaryTarget.channel,
            recipient: primaryTarget.recipient,
            deliveries: deliveryTargets,
            message: approvedJob.customerMessage || "",
            idempotencyKey
          }
        });
      } catch (error) {
        throw asApprovedSendError(error, approvedJob);
      }
    },
    createDepositCheckout: async (jobId, { amount, currency } = {}) => {
      const normalizedJobId = sanitizeString(jobId, "");
      if (!normalizedJobId) {
        throw new ApiError("A job id is required to request a deposit.", 422);
      }

      const body = {};
      if (amount !== undefined && amount !== null && amount !== "") {
        body.amount = Number(amount);
      }
      if (currency) {
        body.currency = sanitizeString(currency, "USD") || "USD";
      }

      return request(`/api/jobs/${encodeURIComponent(normalizedJobId)}/deposit`, {
        method: "POST",
        body
      });
    },
    getBilling: async () => request("/api/billing"),
    listMembers: async () => request("/api/members"),
    inviteMember: async ({ displayName } = {}) => {
      const body = {};
      const name = sanitizeString(displayName, "");
      if (name) {
        body.displayName = name;
      }
      return request("/api/members", {
        method: "POST",
        body
      });
    },
    revokeMember: async (memberId) => {
      const id = sanitizeString(memberId, "");
      if (!id) {
        throw new ApiError("Member id is required.", 422);
      }
      return request(`/api/members/${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
    },
    createBillingCheckout: async ({ planId = "pro", interval = "month", email } = {}) => {
      const requestedPlan = sanitizeString(planId, "pro") || "pro";
      const body = {
        planId: requestedPlan === "starter" ? "pro" : requestedPlan,
        interval: sanitizeString(interval, "month") || "month"
      };
      const billingEmail = sanitizeString(email, "");
      if (billingEmail) {
        body.email = billingEmail;
      }
      return request("/api/billing/checkout", {
        method: "POST",
        body
      });
    },
    createBillingPortalSession: async () => request("/api/billing/portal", {
      method: "POST",
      body: {}
    }),
    processCapturedJob: async (job, { transcript, audioBase64, mimeType, photos } = {}) => {
      if (!job || typeof job !== "object" || !sanitizeString(job.id, "")) {
        throw new ApiError("A valid job is required for capture processing.", 422);
      }

      if (!CAPTURE_PROCESSING_STATUSES.has(job.status)) {
        throw new ApiError(
          `Capture processing is only available before approval. Current status: ${job.status || "unknown"}.`,
          409
        );
      }

      const transcriptInput = sanitizeString(transcript, "");
      const audioPayload = sanitizeString(audioBase64, "");
      if (!transcriptInput && !audioPayload) {
        throw new ApiError("Captured audio or transcript input is required.", 422);
      }

      const originalJob = job;
      const nextPhotos = mergePhotos(job.photos, normalizePhotos(photos));
      const resolvedLaborRate = normalizeLaborRate(job?.laborRate) ?? defaultLaborRate ?? 0;
      let workingJob = await persistJob(request, job, {
        photos: nextPhotos,
        laborRate: resolvedLaborRate
      }, "capture_photos");

      workingJob = await persistCaptureProgress(request, workingJob, "recording_added");

      workingJob = await persistCaptureProgress(request, workingJob, "transcribing");

      const transcriptionPayload = await request("/api/providers/transcribe", {
        method: "POST",
        body: {
          transcript: transcriptInput || workingJob.rawTranscript || "",
          audioBase64: audioPayload || undefined,
          mimeType: sanitizeString(mimeType, "")
        }
      });

      const transcriptText = resolveTranscriptText(transcriptionPayload, transcriptInput);
      if (!transcriptText) {
        throw new ApiError("Transcription response did not include transcript text.", 502);
      }

      const voiceEditedJob = applyVoiceEditInstructions(workingJob, transcriptText);
      const voiceEditChanges = summarizeVoiceEditChanges(originalJob, voiceEditedJob);

      workingJob = await persistCaptureProgress(request, workingJob, "extracting", {
        ...voiceEditedJob,
        rawTranscript: transcriptText
      });

      const extractionPayload = await request("/api/providers/extract", {
        method: "POST",
        body: {
          job: buildExtractionContext(workingJob),
          transcript: transcriptText
        }
      });

      const extraction = resolveExtractionDraft(extractionPayload);
      const mergedDraft = mergeCapturedDraftWithExtraction(originalJob, workingJob, extraction);
      const captureReview = buildCaptureReviewState({
        transcriptInput,
        transcriptText,
        originalJob,
        mergedJob: mergedDraft,
        voiceEditChanges
      });
      workingJob = await persistJob(request, mergedDraft, {
        status: "ready_for_review"
      }, "ready_for_review");

      return {
        job: workingJob,
        transcription: transcriptionPayload,
        extraction: extractionPayload,
        captureReview
      };
    }
  };

  function resolveAuthToken() {
    const sessionToken = sanitizeString(sessionAuth?.accessToken, "");
    if (sessionToken) {
      return sessionToken;
    }

    if (sessionAuthRequired) {
      return "";
    }

    return fallbackAuthToken;
  }

  async function sendRequest(path, {
    method = "GET",
    body = undefined,
    headers = {},
    includeAuth = true,
    bearerToken = "",
    resolvedOrgId = orgId,
    clientRequestId = ""
  } = {}) {
    const requestHeaders = {
      "Content-Type": "application/json",
      "Accept": "application/json",
      ...(headers || {})
    };
    if (clientRequestId) {
      requestHeaders["x-tradeflow-client-request-id"] = clientRequestId;
    }
    if (includeAuth) {
      requestHeaders.Authorization = `Bearer ${bearerToken}`;
    }
    if (resolvedOrgId) {
      requestHeaders["x-tradeflow-org"] = resolvedOrgId;
    }

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: requestHeaders,
      body: body ? JSON.stringify(body) : undefined
    });
    const payload = await safeJson(response);
    return { response, payload };
  }

  async function refreshSessionAuth(resolvedOrgId) {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    const refreshToken = sanitizeString(sessionAuth?.refreshToken, "");
    if (!refreshToken) {
      clearSessionAuthState();
      throw new ApiError("Session expired. Please sign in again.", 401);
    }

    refreshInFlight = (async () => {
      const { response, payload } = await sendRequest("/api/auth/session/refresh", {
        method: "POST",
        includeAuth: false,
        resolvedOrgId,
        body: {
          refreshToken,
          orgId: resolvedOrgId
        }
      });

      if (!response.ok) {
        clearSessionAuthState();
        throw new ApiError("Session expired. Please sign in again.", response.status || 401);
      }

      const nextSessionAuth = normalizeSessionAuth(
        payload?.sessionAuth
        || payload?.session
        || payload?.auth?.session
      );
      if (!nextSessionAuth) {
        clearSessionAuthState();
        throw new ApiError("Session expired. Please sign in again.", 401);
      }

      applySessionAuth(nextSessionAuth);
      return nextSessionAuth;
    })();

    try {
      return await refreshInFlight;
    } finally {
      refreshInFlight = null;
    }
  }

  function shouldAttemptSessionRefresh({
    path,
    options,
    includeAuth,
    usingSessionToken,
    response,
    payload
  }) {
    if (!includeAuth || !usingSessionToken) {
      return false;
    }
    if (options?._sessionRefreshRetried) {
      return false;
    }
    if (response?.status !== 401) {
      return false;
    }
    if (isAuthPath(path)) {
      return false;
    }

    const refreshToken = sanitizeString(sessionAuth?.refreshToken, "");
    if (!refreshToken) {
      return false;
    }

    const errorText = sanitizeString(payload?.error, "").toLowerCase();
    if (!errorText) {
      return true;
    }

    return errorText.includes("session")
      || errorText.includes("expired")
      || errorText.includes("token")
      || errorText.includes("unauthorized");
  }

  function isCurrentSessionAccessToken(token) {
    const sessionToken = sanitizeString(sessionAuth?.accessToken, "");
    if (!sessionToken) {
      return false;
    }
    return sessionToken === sanitizeString(token, "");
  }

  function applySessionAuth(nextSessionAuth) {
    sessionAuth = normalizeSessionAuth(nextSessionAuth);
    if (sessionAuth) {
      sessionAuthRequired = true;
    }
    notifySessionAuthChanged(sessionAuth);
    return sessionAuth ? { ...sessionAuth } : null;
  }

  function clearSessionAuthState() {
    sessionAuth = null;
    notifySessionAuthChanged(null);
    return null;
  }

  function notifySessionAuthChanged(nextSessionAuth) {
    if (!onSessionAuthChanged) {
      return;
    }

    const payload = nextSessionAuth ? { ...nextSessionAuth } : null;
    try {
      const maybePromise = onSessionAuthChanged(payload);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.catch(() => {});
      }
    } catch {
      // Do not throw: persistence callback failures should not break runtime requests.
    }
  }

  function isAuthPath(path) {
    const normalized = sanitizeString(path, "");
    return normalized.startsWith("/api/auth/");
  }
}

function isCrossOrgAccessDeniedError(payload) {
  const errorText = sanitizeString(payload?.error, "").toLowerCase();
  return errorText.includes("cross-org access denied");
}

async function persistJob(request, job, updates, stage) {
  const payload = {
    ...job,
    ...(updates || {})
  };

  const response = await request(`/api/jobs/${encodeURIComponent(job.id)}`, {
    method: "PUT",
    body: payload
  });

  if (!response?.job) {
    throw new ApiError(`Missing job payload after stage ${stage}.`, 502);
  }

  return response.job;
}

async function persistCaptureProgress(request, job, targetStatus, updates = {}) {
  const currentIndex = CAPTURE_PROCESSING_STATUS_SEQUENCE.indexOf(job.status);
  const targetIndex = CAPTURE_PROCESSING_STATUS_SEQUENCE.indexOf(targetStatus);
  const nextStatus = currentIndex >= 0 && targetIndex >= 0 && currentIndex < targetIndex
    ? targetStatus
    : job.status;
  const normalizedUpdates = updates || {};

  if (nextStatus === job.status && Object.keys(normalizedUpdates).length === 0) {
    return job;
  }

  return persistJob(request, job, {
    ...normalizedUpdates,
    status: nextStatus
  }, targetStatus);
}

function resolveTranscriptText(payload, fallbackTranscript) {
  const direct = sanitizeString(payload?.transcript, "");
  if (direct) {
    return direct;
  }

  const fallback = sanitizeString(fallbackTranscript, "");
  return fallback || "";
}

function resolveExtractionDraft(payload) {
  const candidate = payload?.extraction && typeof payload.extraction === "object"
    ? payload.extraction
    : payload;

  const summary = sanitizeString(candidate?.summary, "");
  const recommendedFollowUp = sanitizeString(candidate?.recommendedFollowUp, "");
  const customerMessage = sanitizeString(candidate?.customerMessage, "");

  if (!summary || !recommendedFollowUp || !customerMessage || !Array.isArray(candidate?.lineItems)) {
    throw new ApiError("Extraction response did not match expected shape.", 502);
  }

  const customer = normalizeExtractedCustomer(candidate?.customer);

  return {
    summary,
    lineItems: candidate.lineItems,
    recommendedFollowUp,
    customerMessage,
    ...(customer ? { customer } : {})
  };
}

function normalizeExtractedCustomer(value) {
  if (value === undefined || value === null) {
    return null;
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError("Extraction response did not match expected shape.", 502);
  }

  const allowedFields = new Set(["name", "phone", "address", "email"]);
  const normalized = {};
  for (const key of Object.keys(value)) {
    if (!allowedFields.has(key)) {
      throw new ApiError("Extraction response did not match expected shape.", 502);
    }

    const fieldValue = sanitizeString(value[key], "");
    if (fieldValue) {
      normalized[key] = fieldValue;
    }
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
}

function buildCaptureReviewState({
  transcriptInput,
  transcriptText,
  originalJob,
  mergedJob,
  voiceEditChanges
}) {
  const resolvedTranscriptInput = sanitizeString(transcriptInput, "");
  const resolvedTranscriptText = sanitizeString(transcriptText, "");
  const usedFallbackTranscript = Boolean(resolvedTranscriptInput)
    && resolvedTranscriptText === resolvedTranscriptInput;
  const hasRecognizedVoiceEdits = Array.isArray(voiceEditChanges) && voiceEditChanges.length > 0;
  const lowConfidence = usedFallbackTranscript || !hasRecognizedVoiceEdits;
  if (!lowConfidence) {
    return null;
  }

  const changedFields = summarizeCaptureFieldChanges(originalJob, mergedJob);
  return {
    level: "low",
    title: "Review this voice update",
    body: usedFallbackTranscript
      ? "Tradeflow could not confirm the recording, so review the updated fields before sending."
      : "Tradeflow did not detect a clear voice command, so review the updated fields before sending.",
    changes: changedFields
  };
}

function summarizeCaptureFieldChanges(beforeJob, afterJob) {
  const before = beforeJob && typeof beforeJob === "object" ? beforeJob : {};
  const after = afterJob && typeof afterJob === "object" ? afterJob : {};
  const beforeCustomer = before.customer && typeof before.customer === "object" ? before.customer : {};
  const afterCustomer = after.customer && typeof after.customer === "object" ? after.customer : {};
  const changes = [];

  appendCaptureFieldChange(changes, beforeCustomer.name, afterCustomer.name, "customer.name", "Customer name");
  appendCaptureFieldChange(changes, beforeCustomer.phone, afterCustomer.phone, "customer.phone", "Phone number");
  appendCaptureFieldChange(changes, beforeCustomer.email, afterCustomer.email, "customer.email", "Email address");
  appendCaptureFieldChange(changes, beforeCustomer.address, afterCustomer.address, "customer.address", "Job location");
  appendCaptureFieldChange(changes, before.tradeType, after.tradeType, "tradeType", "Trade type");
  appendCaptureFieldChange(changes, before.laborRate, after.laborRate, "laborRate", "Labor rate");
  appendCaptureFieldChange(changes, before.summary, after.summary, "summary", "Scope summary");
  appendCaptureFieldChange(
    changes,
    before.recommendedFollowUp,
    after.recommendedFollowUp,
    "recommendedFollowUp",
    "Follow-up notes"
  );
  appendCaptureFieldChange(changes, before.customerMessage, after.customerMessage, "customerMessage", "Customer message");

  const beforeLineItems = JSON.stringify(normalizeLineItemsForMerge(before.lineItems));
  const afterLineItems = JSON.stringify(normalizeLineItemsForMerge(after.lineItems));
  if (beforeLineItems !== afterLineItems) {
    changes.push({
      key: "lineItems",
      label: "Estimate items"
    });
  }

  return changes;
}

function appendCaptureFieldChange(changes, beforeValue, afterValue, key, label) {
  if (normalizeComparableCaptureValue(beforeValue) === normalizeComparableCaptureValue(afterValue)) {
    return;
  }

  changes.push({
    key,
    label
  });
}

function normalizeComparableCaptureValue(value) {
  if (value === null || value === undefined) {
    return "";
  }

  if (typeof value === "number") {
    return roundMoney(value).toFixed(2);
  }

  return sanitizeString(value, "").trim().toLowerCase();
}

function mergeCapturedDraftWithExtraction(originalJob, job, extraction) {
  const currentJob = job && typeof job === "object" ? job : {};
  const original = originalJob && typeof originalJob === "object" ? originalJob : {};
  // Recapture / "additional time" recordings must not wipe a prior estimate.
  // First capture (empty transcript, still drafting) still lets extraction fill.
  const preserveExistingEstimate = shouldPreserveExistingEstimate(original);
  const mergedCustomer = mergeCapturedCustomer(original.customer, currentJob.customer, extraction.customer);
  const summary = mergeCapturedTextField(
    currentJob.summary,
    original.summary,
    extraction.summary,
    preserveExistingEstimate
  );
  const recommendedFollowUp = mergeCapturedTextField(
    currentJob.recommendedFollowUp,
    original.recommendedFollowUp,
    extraction.recommendedFollowUp,
    preserveExistingEstimate
  );
  const customerMessage = mergeCapturedTextField(
    currentJob.customerMessage,
    original.customerMessage,
    extraction.customerMessage,
    preserveExistingEstimate
  );
  const lineItems = mergeCapturedLineItems(
    original.lineItems,
    currentJob.lineItems,
    extraction.lineItems,
    preserveExistingEstimate
  );

  return {
    ...currentJob,
    customer: mergedCustomer,
    summary,
    recommendedFollowUp,
    customerMessage,
    lineItems
  };
}

function shouldPreserveExistingEstimate(job) {
  const status = sanitizeString(job?.status, "");
  if (status === "ready_for_review") {
    return true;
  }

  return Boolean(sanitizeString(job?.rawTranscript, ""));
}

function mergeCapturedCustomer(originalCustomer, currentCustomer, extractedCustomer) {
  const original = originalCustomer && typeof originalCustomer === "object" && !Array.isArray(originalCustomer)
    ? originalCustomer
    : {};
  const current = currentCustomer && typeof currentCustomer === "object" && !Array.isArray(currentCustomer)
    ? currentCustomer
    : {};
  const extracted = extractedCustomer && typeof extractedCustomer === "object" && !Array.isArray(extractedCustomer)
    ? extractedCustomer
    : {};

  const merged = {};
  for (const field of ["name", "phone", "address", "email"]) {
    const currentValue = sanitizeString(current[field], "");
    const originalValue = sanitizeString(original[field], "");
    const extractedValue = sanitizeString(extracted[field], "");

    if (currentValue && currentValue !== originalValue) {
      merged[field] = currentValue;
      continue;
    }

    if (extractedValue) {
      merged[field] = extractedValue;
      continue;
    }

    if (currentValue) {
      merged[field] = currentValue;
      continue;
    }

    if (originalValue) {
      merged[field] = originalValue;
    }
  }

  return merged;
}

function mergeCapturedTextField(currentValue, originalValue, extractedValue, preserveExisting = false) {
  const current = sanitizeString(currentValue, "");
  const original = sanitizeString(originalValue, "");
  const extracted = sanitizeString(extractedValue, "");

  if (current && current !== original) {
    return current;
  }

  // On recapture, keep the contractor's existing estimate text unless they
  // explicitly voice-edited it this session.
  if (preserveExisting && original) {
    return original;
  }

  if (extracted) {
    return extracted;
  }

  return current;
}

function mergeCapturedLineItems(
  originalLineItems,
  currentLineItems,
  extractedLineItems,
  preserveExisting = false
) {
  const normalizedOriginal = normalizeLineItemsForMerge(originalLineItems);
  const normalizedCurrent = normalizeLineItemsForMerge(currentLineItems);
  const normalizedExtracted = normalizeLineItemsForMerge(extractedLineItems);

  if (normalizedCurrent.length !== normalizedOriginal.length) {
    if (preserveExisting) {
      // Voice already changed the line items — keep that result. Do not layer
      // extraction replacements on top during recapture.
      return normalizedCurrent;
    }

    return mergeUniqueLineItems(normalizedCurrent, normalizedExtracted);
  }

  if (normalizedExtracted.length > 0) {
    // Recapture must keep the prior estimate. Voice-added line items already
    // diverge current from original (handled above). Do not let extraction
    // replace or append over an unchanged estimate.
    if (preserveExisting && normalizedCurrent.length > 0) {
      return normalizedCurrent;
    }

    return normalizedExtracted;
  }

  return normalizedCurrent;
}

function mergeUniqueLineItems(primaryItems, additionalItems) {
  const merged = [];
  const seen = new Set();

  for (const item of normalizeLineItemsForMerge(primaryItems)) {
    const signature = lineItemSignature(item);
    if (!signature || seen.has(signature)) {
      continue;
    }

    seen.add(signature);
    merged.push(item);
  }

  for (const item of normalizeLineItemsForMerge(additionalItems)) {
    const signature = lineItemSignature(item);
    if (!signature || seen.has(signature)) {
      continue;
    }

    seen.add(signature);
    merged.push(item);
  }

  return merged;
}

function lineItemSignature(item) {
  const description = sanitizeString(item?.description, "").toLowerCase();
  const quantity = roundMoney(Number(item?.quantity) || 0).toFixed(2);
  const unitPrice = roundMoney(Number(item?.unitPrice) || 0).toFixed(2);
  const total = roundMoney(Number(item?.total) || 0).toFixed(2);

  if (!description && quantity === "0.00" && unitPrice === "0.00" && total === "0.00") {
    return "";
  }

  return `${description}|${quantity}|${unitPrice}|${total}`;
}

function normalizeLineItemsForMerge(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.map((item) => ({
    description: sanitizeString(item?.description, ""),
    quantity: Number(item?.quantity),
    unitPrice: Number(item?.unitPrice),
    total: Number(item?.total)
  }));
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function resolveDeliveryTargets(job) {
  const targets = [];

  const phone = toE164SmsPhoneNumber(job?.customer?.phone);
  if (phone) {
    targets.push({ channel: "sms", recipient: phone });
  }

  const email = sanitizeString(job?.customer?.email, "");
  if (email) {
    targets.push({ channel: "email", recipient: email });
  }

  if (targets.length === 0) {
    throw new ApiError(
      "Job approved, but no customer phone/email is available for send delivery.",
      422
    );
  }

  return targets;
}

function toE164SmsPhoneNumber(value) {
  const digits = sanitizeString(value, "")?.replace(/\D+/g, "") || "";
  if (!digits) {
    return "";
  }

  if (digits.length === 10) {
    return `+1${digits}`;
  }

  if (digits.length === 11 && digits.startsWith("1")) {
    return `+${digits}`;
  }

  if (digits.length >= 8) {
    return `+${digits}`;
  }

  return "";
}

function buildSendIdempotencyKey(job, message, targets = []) {
  const jobId = sanitizeString(job?.id, "job");
  const text = sanitizeString(message, "");
  const targetSignature = Array.isArray(targets)
    ? targets
        .map((target) => {
          const channel = sanitizeString(target?.channel, "");
          const recipient = sanitizeString(target?.recipient, "");
          return channel && recipient ? `${channel}:${recipient}` : "";
        })
        .filter(Boolean)
        .sort()
        .join("|")
    : "";
  return `mobile-send-${jobId}-${hashString(`${jobId}|${text}|${targetSignature}`)}`;
}

function hashString(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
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

    const name = sanitizeString(item.name, "");
    const url = sanitizeString(item.url, "");
    if (!name || !url) {
      continue;
    }

    normalized.push({ name, url });
  }

  return normalized;
}

function mergePhotos(existing, additions) {
  const base = normalizePhotos(existing);
  const next = normalizePhotos(additions);
  if (next.length === 0) {
    return base;
  }
  return [...base, ...next];
}

function resolveErrorMessage(payload, status) {
  if (payload && typeof payload.error === "string" && payload.error.trim().length > 0) {
    return payload.error.trim();
  }

  return `Request failed (${status})`;
}

function resolveResponseDetail(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return "";
  }

  const detail = sanitizeString(payload.detail, "");
  if (detail) {
    return detail;
  }

  const error = sanitizeString(payload.error, "");
  return error || "";
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function normalizeBaseUrl(value, runtimePlatform) {
  const normalized = sanitizeString(value, resolveDefaultRuntimeBaseUrl(runtimePlatform)).replace(/\/+$/, "");
  if (runtimePlatform !== "android") {
    return normalized;
  }

  try {
    const parsed = new URL(normalized);
    const host = sanitizeString(parsed.hostname, "").toLowerCase();
    if (!ANDROID_LOOPBACK_HOSTS.has(host)) {
      return normalized;
    }

    parsed.hostname = "10.0.2.2";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return normalized;
  }
}

function resolveTransportGuard(baseUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    return {
      ok: false,
      error: "Backend URL is invalid. Use a full http(s) URL."
    };
  }

  const protocol = sanitizeString(parsedUrl.protocol, "").toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      ok: false,
      error: "Backend URL must use http or https."
    };
  }

  const host = normalizeHost(sanitizeString(parsedUrl.hostname, "").toLowerCase());
  const localhostHosts = new Set(["localhost", "127.0.0.1", "::1", "10.0.2.2", "10.0.3.2"]);
  if (protocol === "http:" && !localhostHosts.has(host)) {
    return {
      ok: false,
      error: "Insecure backend URL blocked. Use https for non-localhost backends."
    };
  }

  return {
    ok: true,
    error: ""
  };
}

function normalizeHost(host) {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

function normalizeLaborRate(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }

  return Math.round(parsed * 100) / 100;
}

function buildExtractionContext(job) {
  const lineItems = Array.isArray(job?.lineItems) ? job.lineItems.map((item) => ({ ...(item || {}) })) : [];
  return {
    id: sanitizeString(job?.id, ""),
    status: sanitizeString(job?.status, "extracting"),
    tradeType: sanitizeString(job?.tradeType, ""),
    laborRate: Number.isFinite(Number(job?.laborRate)) ? Number(job.laborRate) : 0,
    lineItems
  };
}

function asApprovedSendError(error, approvedJob) {
  if (error instanceof ApiError) {
    error.approvedJob = approvedJob;
    return error;
  }

  const wrapped = new ApiError(
    sanitizeString(error?.message, "Job approved, but send failed due to network/runtime error."),
    502
  );
  wrapped.approvedJob = approvedJob;
  return wrapped;
}

