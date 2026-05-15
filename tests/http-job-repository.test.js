import test from "node:test";
import assert from "node:assert/strict";
import { HttpJobRepository } from "../apps/web/src/infrastructure/http-job-repository.js";
import { InMemoryJobRepository } from "../apps/web/src/repository.js";

function createFixtureJob(overrides = {}) {
  return {
    id: overrides.id || "job-http-1",
    customer: {
      name: "A. Customer",
      phone: "555-0101",
      address: "10 Oak Street",
      ...(overrides.customer || {})
    },
    tradeType: overrides.tradeType || "Plumbing",
    laborRate: overrides.laborRate ?? 95,
    rawTranscript: overrides.rawTranscript || "Repaired valve and tested pressure.",
    photos: overrides.photos || [],
    status: overrides.status || "draft",
    summary: overrides.summary || "Draft summary",
    lineItems: overrides.lineItems || [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 }
    ],
    recommendedFollowUp: overrides.recommendedFollowUp || "Inspect in 30 days.",
    customerMessage: overrides.customerMessage || "Work complete.",
    createdAt: overrides.createdAt || "2026-05-14T00:00:00.000Z"
  };
}

function createJsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

function durablePersistence() {
  return {
    attempted: true,
    persisted: true,
    degraded: false,
    reason: "durable",
    updatedAt: new Date().toISOString()
  };
}

test("http repository saves and reads jobs with auth/org headers", async () => {
  const requests = [];
  const jobs = new Map();

  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, init });

    const parsedUrl = new URL(url);
    const auth = init.headers?.Authorization;
    const org = init.headers?.["x-tradeflow-org"];

    if (auth !== "Bearer token-a") {
      return createJsonResponse(401, { error: "Missing token" });
    }

    if (org !== "org-a") {
      return createJsonResponse(403, { error: "Cross-org access denied" });
    }

    if (init.method === "GET" && parsedUrl.pathname === "/api/jobs") {
      return createJsonResponse(200, {
        jobs: Array.from(jobs.values()),
        persistence: durablePersistence()
      });
    }

    const match = /^\/api\/jobs\/(.+)$/.exec(parsedUrl.pathname);
    if (!match) {
      return createJsonResponse(404, { error: "Not found" });
    }

    const jobId = decodeURIComponent(match[1]);

    if (init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      jobs.set(jobId, payload);
      return createJsonResponse(200, {
        job: payload,
        persistence: durablePersistence()
      });
    }

    if (init.method === "GET") {
      if (!jobs.has(jobId)) {
        return createJsonResponse(404, {
          error: "Job not found",
          persistence: durablePersistence()
        });
      }

      return createJsonResponse(200, {
        job: jobs.get(jobId),
        persistence: durablePersistence()
      });
    }

    return createJsonResponse(405, { error: "Method not allowed" });
  };

  const persistenceEvents = [];
  const repository = new HttpJobRepository({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl,
    onPersistenceStatusChange: (status) => persistenceEvents.push(status)
  });

  const input = createFixtureJob();
  const saved = await repository.save(input);

  assert.equal(saved.id, input.id);
  assert.equal(saved.persistence.persisted, true);
  assert.equal(saved.persistence.degraded, false);

  const found = await repository.findById(input.id);
  assert.ok(found);
  assert.equal(found.id, input.id);

  const listed = await repository.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, input.id);

  assert.equal(repository.isPersistenceDegraded(), false);
  assert.equal(repository.getPersistenceStatus().persisted, true);
  assert.ok(persistenceEvents.length >= 3);

  assert.equal(requests[0].init.headers.Authorization, "Bearer token-a");
  assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-a");
});

test("http repository degrades to fallback repository when backend is unavailable", async () => {
  const fetchImpl = async () => {
    throw new Error("backend down");
  };

  const repository = new HttpJobRepository({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl
  });

  const input = createFixtureJob({ id: "job-http-fallback" });

  const saved = await repository.save(input);
  assert.equal(saved.id, input.id);
  assert.equal(saved.persistence.persisted, false);
  assert.equal(saved.persistence.degraded, true);

  const found = await repository.findById(input.id);
  assert.ok(found);
  assert.equal(found.id, input.id);

  const listed = await repository.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, input.id);

  const persistence = repository.getPersistenceStatus();
  assert.equal(persistence.degraded, true);
  assert.equal(persistence.persisted, false);
  assert.equal(repository.isPersistenceDegraded(), true);
  assert.equal(persistence.reason, "backend_down");
});

test("http repository prefers backend canonical job over stale fallback copy", async () => {
  const fallbackRepository = new InMemoryJobRepository();
  const staleJob = createFixtureJob({
    id: "job-http-canonical",
    summary: "Stale fallback summary",
    status: "approved"
  });

  await fallbackRepository.save(staleJob);

  const canonicalJob = createFixtureJob({
    id: "job-http-canonical",
    summary: "Canonical server summary",
    status: "ready_for_review"
  });

  const fetchImpl = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    if (init.method === "GET" && parsedUrl.pathname === "/api/jobs/job-http-canonical") {
      return createJsonResponse(200, {
        job: canonicalJob,
        persistence: durablePersistence()
      });
    }

    return createJsonResponse(404, {
      error: "Not found",
      persistence: durablePersistence()
    });
  };

  const repository = new HttpJobRepository({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl,
    fallbackRepository
  });

  const found = await repository.findById("job-http-canonical");
  assert.ok(found);
  assert.equal(found.summary, "Canonical server summary");
  assert.equal(found.status, "ready_for_review");

  const fallbackCopy = await fallbackRepository.findById("job-http-canonical");
  assert.ok(fallbackCopy);
  assert.equal(fallbackCopy.summary, "Canonical server summary");
  assert.equal(fallbackCopy.status, "ready_for_review");
  assert.equal(repository.isPersistenceDegraded(), false);
});

test("http repository does not surface stale fallback state when backend responds successfully", async () => {
  const fallbackRepository = new InMemoryJobRepository();
  await fallbackRepository.save(createFixtureJob({
    id: "job-http-stale-only",
    summary: "Only in fallback cache"
  }));

  const fetchImpl = async (url, init = {}) => {
    const parsedUrl = new URL(url);

    if (init.method === "GET" && parsedUrl.pathname === "/api/jobs/job-http-stale-only") {
      return createJsonResponse(404, {
        error: "Job not found",
        persistence: durablePersistence()
      });
    }

    if (init.method === "GET" && parsedUrl.pathname === "/api/jobs") {
      return createJsonResponse(200, {
        jobs: [],
        persistence: durablePersistence()
      });
    }

    return createJsonResponse(404, {
      error: "Not found",
      persistence: durablePersistence()
    });
  };

  const repository = new HttpJobRepository({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl,
    fallbackRepository
  });

  const found = await repository.findById("job-http-stale-only");
  assert.equal(found, null);

  const listed = await repository.list();
  assert.deepEqual(listed, []);

  assert.equal(repository.getPersistenceStatus().persisted, true);
  assert.equal(repository.isPersistenceDegraded(), false);
});

test("http repository queues failed saves and flushes pending writes before list", async () => {
  const jobs = new Map();
  const requests = [];
  let backendAvailable = false;

  const fetchImpl = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    requests.push(`${init.method || "GET"} ${parsedUrl.pathname}`);

    if (!backendAvailable) {
      throw new Error("backend down");
    }

    if (init.method === "PUT" && /^\/api\/jobs\/.+/.test(parsedUrl.pathname)) {
      const payload = JSON.parse(init.body || "{}");
      const jobId = decodeURIComponent(parsedUrl.pathname.slice("/api/jobs/".length));
      jobs.set(jobId, payload);
      return createJsonResponse(200, {
        job: payload,
        persistence: durablePersistence()
      });
    }

    if (init.method === "GET" && parsedUrl.pathname === "/api/jobs") {
      return createJsonResponse(200, {
        jobs: Array.from(jobs.values()),
        persistence: durablePersistence()
      });
    }

    return createJsonResponse(404, {
      error: "Not found",
      persistence: durablePersistence()
    });
  };

  const repository = new HttpJobRepository({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl
  });

  const queuedJob = createFixtureJob({ id: "job-queued-1", summary: "Queued while offline" });
  const queuedSave = await repository.save(queuedJob);
  assert.equal(queuedSave.persistence.persisted, false);
  assert.equal(queuedSave.persistence.degraded, true);
  assert.equal(queuedSave.persistence.reason, "queued_backend_down");

  backendAvailable = true;

  const listed = await repository.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, queuedJob.id);

  const lastThreeRequests = requests.slice(-3);
  assert.deepEqual(lastThreeRequests, [
    "PUT /api/jobs/job-queued-1",
    "PUT /api/jobs/job-queued-1",
    "GET /api/jobs"
  ]);
  assert.equal(repository.getPersistenceStatus().persisted, true);
  assert.equal(repository.isPersistenceDegraded(), false);
});

test("http repository flushes queued writes before a new successful save", async () => {
  const jobs = new Map();
  const requests = [];
  let backendAvailable = false;

  const fetchImpl = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    requests.push(`${init.method || "GET"} ${parsedUrl.pathname}`);

    if (!backendAvailable) {
      throw new Error("backend down");
    }

    if (init.method === "PUT" && /^\/api\/jobs\/.+/.test(parsedUrl.pathname)) {
      const payload = JSON.parse(init.body || "{}");
      const jobId = decodeURIComponent(parsedUrl.pathname.slice("/api/jobs/".length));
      jobs.set(jobId, payload);
      return createJsonResponse(200, {
        job: payload,
        persistence: durablePersistence()
      });
    }

    if (init.method === "GET" && parsedUrl.pathname === "/api/jobs") {
      return createJsonResponse(200, {
        jobs: Array.from(jobs.values()),
        persistence: durablePersistence()
      });
    }

    return createJsonResponse(404, {
      error: "Not found",
      persistence: durablePersistence()
    });
  };

  const repository = new HttpJobRepository({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl
  });

  const queuedJob = createFixtureJob({ id: "job-queued-first" });
  const liveJob = createFixtureJob({ id: "job-live-second" });

  await repository.save(queuedJob);
  backendAvailable = true;

  const saved = await repository.save(liveJob);
  assert.equal(saved.id, liveJob.id);
  assert.equal(saved.persistence.persisted, true);

  assert.deepEqual(requests.slice(0, 3), [
    "PUT /api/jobs/job-queued-first",
    "PUT /api/jobs/job-queued-first",
    "PUT /api/jobs/job-live-second"
  ]);

  const listed = await repository.list();
  assert.equal(listed.length, 2);
  assert.equal(repository.getPersistenceStatus().persisted, true);
  assert.equal(repository.isPersistenceDegraded(), false);
});

