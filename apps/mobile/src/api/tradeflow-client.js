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
  const authToken = sanitizeToken(config?.authToken || "dev-local-token");
  const orgId = sanitizeString(config?.orgId || "org-demo", "org-demo");

  async function request(path, options = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": `Bearer ${authToken}`,
        "x-tradeflow-org": orgId,
        ...(options.headers || {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });

    const payload = await safeJson(response);
    if (!response.ok) {
      throw new ApiError(resolveErrorMessage(payload, response.status), response.status);
    }

    return payload;
  }

  return {
    listJobs: async () => {
      const payload = await request("/api/jobs");
      return Array.isArray(payload?.jobs) ? payload.jobs : [];
    },
    getJob: async (jobId) => request(`/api/jobs/${encodeURIComponent(jobId)}`),
    saveJob: async (job) => request(`/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "PUT",
      body: job
    }),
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

      const target = resolveDeliveryTarget(approvedJob);
      const idempotencyKey = buildSendIdempotencyKey(approvedJob, approvedJob.customerMessage);
      try {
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
        if (error instanceof ApiError) {
          error.approvedJob = approvedJob;
        }
        throw error;
      }
    }
  };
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
