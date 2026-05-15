const DEFAULT_BASE_URL = "http://localhost:4180";

export class HttpTranscriptionProvider {
  #baseUrl;
  #fetchImpl;
  #authToken;
  #orgId;

  constructor({
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    authToken = "dev-local-token",
    orgId = "org-demo"
  } = {}) {
    this.#baseUrl = normalizeBaseUrl(baseUrl);
    this.#fetchImpl = typeof fetchImpl === "function" ? fetchImpl.bind(globalThis) : null;
    this.#authToken = sanitizeToken(authToken);
    this.#orgId = sanitizeOrgId(orgId);
  }

  async transcribe({ transcript, audioBase64, mimeType } = {}) {
    const response = await requestJson({
      fetchImpl: this.#fetchImpl,
      baseUrl: this.#baseUrl,
      path: "/api/providers/transcribe",
      authToken: this.#authToken,
      orgId: this.#orgId,
      body: {
        transcript,
        audioBase64,
        mimeType
      }
    });

    if (typeof response?.transcript === "string") {
      return response.transcript;
    }

    return response;
  }
}

export class HttpStructuredExtractionProvider {
  #baseUrl;
  #fetchImpl;
  #authToken;
  #orgId;

  constructor({
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    authToken = "dev-local-token",
    orgId = "org-demo"
  } = {}) {
    this.#baseUrl = normalizeBaseUrl(baseUrl);
    this.#fetchImpl = typeof fetchImpl === "function" ? fetchImpl.bind(globalThis) : null;
    this.#authToken = sanitizeToken(authToken);
    this.#orgId = sanitizeOrgId(orgId);
  }

  async extract({ job, transcript } = {}) {
    const response = await requestJson({
      fetchImpl: this.#fetchImpl,
      baseUrl: this.#baseUrl,
      path: "/api/providers/extract",
      authToken: this.#authToken,
      orgId: this.#orgId,
      body: {
        job,
        transcript
      }
    });

    if (response && typeof response === "object" && response.extraction) {
      return response.extraction;
    }

    return response;
  }
}

export class HttpProviderRequestError extends Error {
  constructor(status, message) {
    super(message || `HTTP ${status}`);
    this.name = "HttpProviderRequestError";
    this.status = status;
  }
}

async function requestJson({ fetchImpl, baseUrl, path, authToken, orgId, body }) {
  if (typeof fetchImpl !== "function") {
    throw new HttpProviderRequestError(0, "fetch_unavailable");
  }

  const response = await fetchImpl(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "Authorization": `Bearer ${authToken}`,
      "x-tradeflow-org": orgId
    },
    body: JSON.stringify(body || {})
  });

  const payload = await safeJson(response);

  if (!response.ok) {
    const message = typeof payload?.error === "string"
      ? payload.error
      : `provider_http_${response.status}`;
    throw new HttpProviderRequestError(response.status, message);
  }

  return payload;
}

function normalizeBaseUrl(value) {
  if (typeof value !== "string" || value.trim().length === 0) {
    return DEFAULT_BASE_URL;
  }

  return value.replace(/\/+$/, "");
}

function sanitizeToken(value) {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }

  return "dev-local-token";
}

function sanitizeOrgId(value) {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }

  return "org-demo";
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
