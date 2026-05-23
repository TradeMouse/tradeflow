class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.approvedJob = null;
  }
}

export function createTradeflowClient(config) {
  const baseUrl = normalizeBaseUrl(config?.baseUrl || "http://localhost:4180");
  const fallbackAuthToken = sanitizeToken(config?.authToken || "dev-local-token");
  const orgId = sanitizeString(config?.orgId || "org-demo", "org-demo");
  const transportGuard = resolveTransportGuard(baseUrl);
  let sessionAuth = normalizeSessionAuth(config?.sessionAuth);

  async function request(path, options = {}) {
    if (!transportGuard.ok) {
      throw new ApiError(transportGuard.error, 400);
    }

    const bearerToken = sanitizeString(options.authTokenOverride, "") || resolveAuthToken();
    const includeAuth = options.includeAuth !== false;
    const resolvedOrgId = sanitizeString(options.orgIdOverride, "") || orgId;
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json",
      ...(options.headers || {})
    };
    if (includeAuth) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }
    if (resolvedOrgId) {
      headers["x-tradeflow-org"] = resolvedOrgId;
    }

    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });

    const payload = await safeJson(response);
    if (!response.ok) {
      throw new ApiError(resolveErrorMessage(payload, response.status), response.status);
    }

    return payload;
  }

  return {
    getSessionAuth: () => (sessionAuth ? { ...sessionAuth } : null),
    setSessionAuth: (nextSessionAuth) => {
      sessionAuth = normalizeSessionAuth(nextSessionAuth);
      return sessionAuth ? { ...sessionAuth } : null;
    },
    clearSessionAuth: () => {
      sessionAuth = null;
      return null;
    },
    signInWithAccessCode: async ({ accessCode, orgId: signInOrgId } = {}) => {
      const sessionPayload = await request("/api/auth/session/sign-in", {
        method: "POST",
        orgIdOverride: sanitizeString(signInOrgId, orgId),
        body: {
          accessCode: sanitizeToken(accessCode || fallbackAuthToken),
          orgId: sanitizeString(signInOrgId, orgId)
        }
      });

      const nextSessionAuth = normalizeSessionAuth(
        sessionPayload?.sessionAuth
        || sessionPayload?.session
        || sessionPayload?.auth?.session
      );

      if (!nextSessionAuth) {
        throw new ApiError("Session sign-in response did not include access token.", 502);
      }

      sessionAuth = nextSessionAuth;
      return {
        sessionAuth: { ...sessionAuth }
      };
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
        const target = resolveDeliveryTarget(approvedJob);
        const idempotencyKey = buildSendIdempotencyKey(approvedJob, approvedJob.customerMessage);
        return await request(`/api/jobs/${encodeURIComponent(approvedJob.id)}/send`, {
          method: "POST",
          headers: {
            "Idempotency-Key": idempotencyKey
          },
          body: {
            channel: target.channel,
            recipient: target.recipient,
            message: approvedJob.customerMessage || ""
          }
        });
      } catch (error) {
        throw asApprovedSendError(error, approvedJob);
      }
    },
    processCapturedJob: async (job, { transcript, audioBase64, mimeType, photos } = {}) => {
      if (!job || typeof job !== "object" || !sanitizeString(job.id, "")) {
        throw new ApiError("A valid job is required for capture processing.", 422);
      }

      if (job.status !== "draft") {
        throw new ApiError(
          `Capture processing requires draft status. Current status: ${job.status || "unknown"}.`,
          409
        );
      }

      const transcriptInput = sanitizeString(transcript, "");
      const audioPayload = sanitizeString(audioBase64, "");
      if (!transcriptInput && !audioPayload) {
        throw new ApiError("Captured audio or transcript input is required.", 422);
      }

      const nextPhotos = mergePhotos(job.photos, normalizePhotos(photos));
      let workingJob = await persistJob(request, job, {
        photos: nextPhotos
      }, "draft");

      workingJob = await persistJob(request, workingJob, {
        status: "recording_added"
      }, "recording_added");

      workingJob = await persistJob(request, workingJob, {
        status: "transcribing"
      }, "transcribing");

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

      workingJob = await persistJob(request, workingJob, {
        status: "extracting",
        rawTranscript: transcriptText
      }, "extracting");

      const extractionPayload = await request("/api/providers/extract", {
        method: "POST",
        body: {
          job: buildExtractionContext(workingJob),
          transcript: transcriptText
        }
      });

      const extraction = resolveExtractionDraft(extractionPayload);
      const customerBeforeExtraction = mergeExtractedCustomer(job.customer, workingJob.customer);
      workingJob = await persistJob(request, workingJob, {
        status: "ready_for_review",
        rawTranscript: transcriptText,
        customer: mergeExtractedCustomer(customerBeforeExtraction, extraction.customer),
        summary: extraction.summary,
        lineItems: extraction.lineItems,
        recommendedFollowUp: extraction.recommendedFollowUp,
        customerMessage: extraction.customerMessage
      }, "ready_for_review");

      return {
        job: workingJob,
        transcription: transcriptionPayload,
        extraction: extractionPayload
      };
    }
  };

  function resolveAuthToken() {
    const sessionToken = sanitizeString(sessionAuth?.accessToken, "");
    if (sessionToken) {
      return sessionToken;
    }

    return fallbackAuthToken;
  }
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

function mergeExtractedCustomer(existingCustomer, extractedCustomer) {
  const base = existingCustomer && typeof existingCustomer === "object" && !Array.isArray(existingCustomer)
    ? { ...existingCustomer }
    : {};

  if (!extractedCustomer || typeof extractedCustomer !== "object" || Array.isArray(extractedCustomer)) {
    return base;
  }

  const next = { ...base };
  for (const field of ["name", "phone", "address", "email"]) {
    const value = sanitizeString(extractedCustomer[field], "");
    if (value) {
      next[field] = value;
    }
  }

  return next;
}

function resolveDeliveryTarget(job) {
  const phone = sanitizeString(job?.customer?.phone, "");
  if (phone) {
    return { channel: "sms", recipient: phone };
  }

  const email = sanitizeString(job?.customer?.email, "");
  if (email) {
    return { channel: "email", recipient: email };
  }

  throw new ApiError(
    "Job approved, but no customer phone/email is available for send delivery.",
    422
  );
}

function buildSendIdempotencyKey(job, message) {
  const jobId = sanitizeString(job?.id, "job");
  const text = sanitizeString(message, "");
  return `mobile-send-${jobId}-${hashString(`${jobId}|${text}`)}`;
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

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function normalizeBaseUrl(value) {
  return sanitizeString(value, "http://localhost:4180").replace(/\/+$/, "");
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

function normalizeSessionAuth(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const accessToken = sanitizeString(value.accessToken, "");
  if (!accessToken) {
    return null;
  }

  const normalized = {
    accessToken
  };

  const optionalFields = ["refreshToken", "expiresAt", "issuedAt", "subject", "tokenType"];
  for (const field of optionalFields) {
    const fieldValue = sanitizeString(value[field], "");
    if (fieldValue) {
      normalized[field] = fieldValue;
    }
  }

  return normalized;
}

function sanitizeToken(value) {
  return sanitizeString(value, "dev-local-token");
}

function sanitizeString(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
