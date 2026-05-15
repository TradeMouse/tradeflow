import { InMemoryJobRepository } from "../repository.js";

const DEFAULT_BASE_URL = "http://localhost:4180";

export class HttpJobRepository {
  #baseUrl;
  #fetchImpl;
  #authToken;
  #orgId;
  #fallbackRepository;
  #onPersistenceStatusChange;
  #pendingWrites = new Map();
  #lastPersistenceStatus = createPersistenceStatus({
    attempted: false,
    persisted: true,
    reason: "initial_state"
  });

  constructor({
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    authToken = "dev-local-token",
    orgId = "org-demo",
    fallbackRepository = new InMemoryJobRepository(),
    onPersistenceStatusChange = () => {}
  } = {}) {
    this.#baseUrl = normalizeBaseUrl(baseUrl);
    this.#fetchImpl = typeof fetchImpl === "function" ? fetchImpl.bind(globalThis) : null;
    this.#authToken = sanitizeToken(authToken);
    this.#orgId = sanitizeOrgId(orgId);
    this.#fallbackRepository = fallbackRepository;
    this.#onPersistenceStatusChange = typeof onPersistenceStatusChange === "function"
      ? onPersistenceStatusChange
      : () => {};
  }

  async save(job) {
    const snapshot = stripPersistence(clone(job));
    await this.#flushPendingWrites();

    try {
      const response = await this.#request({
        method: "PUT",
        path: `/api/jobs/${encodeURIComponent(job.id)}`,
        body: snapshot
      });

      const serverJob = normalizeResponseJob(response.body) || snapshot;
      this.#pendingWrites.delete(serverJob.id || snapshot.id);
      await this.#fallbackRepository.save(stripPersistence(serverJob));

      const persistence = this.#resolvePersistenceStatus(response.body?.persistence || {
        attempted: true,
        persisted: true,
        reason: "durable"
      });

      this.#setPersistenceStatus(persistence);
      return {
        ...serverJob,
        persistence
      };
    } catch (error) {
      this.#queuePendingWrite(snapshot);
      const fallbackSaved = await this.#fallbackRepository.save(stripPersistence(snapshot));
      const persistence = this.#resolvePersistenceStatus({
        attempted: true,
        persisted: false,
        reason: `queued_${reasonFromError(error)}`
      });

      this.#setPersistenceStatus(persistence);
      return {
        ...fallbackSaved,
        persistence
      };
    }
  }

  async findById(id) {
    try {
      await this.#flushPendingWrites();
      const response = await this.#request({
        method: "GET",
        path: `/api/jobs/${encodeURIComponent(id)}`,
        allowNotFound: true
      });

      if (response.status === 404) {
        const persistence = this.#resolvePersistenceStatus(response.body?.persistence || {
          attempted: true,
          persisted: true,
          reason: "durable"
        });
        this.#setPersistenceStatus(persistence);
        return null;
      }

      const job = normalizeResponseJob(response.body);
      if (job) {
        await this.#fallbackRepository.save(stripPersistence(job));
      }

      const persistence = this.#resolvePersistenceStatus(response.body?.persistence || {
        attempted: true,
        persisted: true,
        reason: "durable"
      });

      this.#setPersistenceStatus(persistence);
      return job;
    } catch (error) {
      const fallback = await this.#fallbackRepository.findById(id);
      this.#setPersistenceStatus(this.#resolvePersistenceStatus({
        attempted: true,
        persisted: false,
        reason: reasonFromError(error)
      }));
      return fallback;
    }
  }

  async list() {
    try {
      await this.#flushPendingWrites();
      const response = await this.#request({
        method: "GET",
        path: "/api/jobs"
      });

      const jobs = normalizeResponseJobs(response.body);
      for (const job of jobs) {
        await this.#fallbackRepository.save(stripPersistence(job));
      }

      const persistence = this.#resolvePersistenceStatus(response.body?.persistence || {
        attempted: true,
        persisted: true,
        reason: "durable"
      });

      this.#setPersistenceStatus(persistence);
      return jobs;
    } catch (error) {
      const fallback = await this.#fallbackRepository.list();
      this.#setPersistenceStatus(this.#resolvePersistenceStatus({
        attempted: true,
        persisted: false,
        reason: reasonFromError(error)
      }));
      return fallback;
    }
  }

  getPersistenceStatus() {
    return clone(this.#lastPersistenceStatus);
  }

  isPersistenceDegraded() {
    return this.#lastPersistenceStatus.degraded;
  }

  async #request({ method, path, body, allowNotFound = false }) {
    if (!this.#fetchImpl) {
      throw new Error("fetch_unavailable");
    }

    const response = await this.#fetchImpl(`${this.#baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": `Bearer ${this.#authToken}`,
        "x-tradeflow-org": this.#orgId
      },
      body: body ? JSON.stringify(body) : undefined
    });

    const payload = await safeJson(response);

    if (response.ok || (allowNotFound && response.status === 404)) {
      return {
        status: response.status,
        body: payload
      };
    }

    throw new HttpRequestError(response.status, payload?.error);
  }

  #queuePendingWrite(job) {
    if (!job || typeof job !== "object" || !job.id) {
      return;
    }

    this.#pendingWrites.set(String(job.id), stripPersistence(clone(job)));
  }

  #resolvePersistenceStatus(status) {
    const resolved = createPersistenceStatus(status);
    if (this.#pendingWrites.size === 0) {
      return resolved;
    }

    return createPersistenceStatus({
      attempted: true,
      persisted: false,
      reason: resolved.persisted ? "queued_writes_pending" : resolved.reason
    });
  }

  async #flushPendingWrites() {
    if (this.#pendingWrites.size === 0) {
      return true;
    }

    const entries = Array.from(this.#pendingWrites.entries());
    for (const [jobId, pendingJob] of entries) {
      try {
        const response = await this.#request({
          method: "PUT",
          path: `/api/jobs/${encodeURIComponent(jobId)}`,
          body: stripPersistence(clone(pendingJob))
        });

        const canonicalJob = normalizeResponseJob(response.body) || pendingJob;
        await this.#fallbackRepository.save(stripPersistence(canonicalJob));
        this.#pendingWrites.delete(jobId);
      } catch {
        return false;
      }
    }

    return true;
  }

  #setPersistenceStatus(status) {
    this.#lastPersistenceStatus = createPersistenceStatus(status);

    try {
      this.#onPersistenceStatusChange(clone(this.#lastPersistenceStatus));
    } catch {
      // Keep repository behavior resilient if callback logic fails.
    }
  }
}

class HttpRequestError extends Error {
  constructor(status, message) {
    super(message || `HTTP ${status}`);
    this.status = status;
    this.name = "HttpRequestError";
  }
}

function normalizeBaseUrl(value) {
  if (typeof value !== "string" || value.trim().length === 0) {
    return DEFAULT_BASE_URL;
  }

  return value.replace(/\/+$/, "");
}

function normalizeResponseJob(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  if (payload.job && typeof payload.job === "object") {
    return stripPersistence(payload.job);
  }

  return null;
}

function normalizeResponseJobs(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.jobs)) {
    return [];
  }

  return payload.jobs
    .filter((job) => job && typeof job === "object")
    .map((job) => stripPersistence(job));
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

function stripPersistence(job) {
  if (!job || typeof job !== "object") {
    return job;
  }

  const { persistence: _ignored, ...rest } = job;
  return rest;
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function reasonFromError(error) {
  if (error && typeof error === "object" && typeof error.status === "number") {
    return `http_${error.status}`;
  }

  const message = sanitizeReason(error?.message || "network_error");
  return message || "network_error";
}

function sanitizeReason(value) {
  if (typeof value !== "string") {
    return "unknown";
  }

  const normalized = value
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 80);

  return normalized || "unknown";
}

function createPersistenceStatus(input) {
  return {
    attempted: Boolean(input?.attempted),
    persisted: Boolean(input?.persisted),
    degraded: !Boolean(input?.persisted),
    reason: sanitizeReason(input?.reason || "unknown"),
    updatedAt: new Date().toISOString()
  };
}

function clone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value));
}
