import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyOfflineSyncError,
  createOfflineOperationQueue
} from "../apps/mobile/src/sync/offline-operation-queue.js";

function createMemoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, String(value));
    }
  };
}

function createJob(id, overrides = {}) {
  return {
    id,
    customer: {
      name: "Alex Customer",
      phone: "+15550001111",
      address: "42 Service Lane",
      email: "alex@example.com"
    },
    status: "ready_for_review",
    tradeType: "plumbing",
    laborRate: 125,
    summary: "Summary",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "Estimate ready.",
    rawTranscript: "",
    photos: [],
    createdAt: "2026-05-23T23:00:00.000Z",
    ...overrides
  };
}

function createStatusError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function readPersistedOperations(storage, storageKey) {
  const raw = await storage.getItem(storageKey);
  assert.ok(raw, "Expected queue state to be persisted.");
  const parsed = JSON.parse(raw);
  const operations = Array.isArray(parsed?.operations) ? parsed.operations : [];
  return operations;
}

test("offline queue persists pending operations across rehydration", async () => {
  const storage = createMemoryStorage();
  const now = () => Date.parse("2026-05-24T00:00:00.000Z");

  const queueA = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-persist",
    now,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queueA.enqueueSave(
    createJob("job-persist-1"),
    { error: createStatusError(503, "Backend unavailable") }
  );

  const queueB = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-persist",
    now,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  const snapshot = await queueB.hydrate();
  assert.equal(snapshot.totalCount, 1);
  assert.equal(snapshot.pendingCount, 1);
  assert.equal(snapshot.conflictCount, 0);
  assert.equal(snapshot.operations[0].kind, "save");
  assert.equal(snapshot.operations[0].lastFailureType, "transient");
});

test("offline queue captures per-job conflict details for UI conflict messaging", async () => {
  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-conflict-details",
    now: () => Date.parse("2026-05-24T00:05:00.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  const snapshot = await queue.enqueueSave(
    createJob("job-create-conflict"),
    { error: createStatusError(409, "Version conflict while creating draft") }
  );

  assert.equal(snapshot.totalCount, 1);
  assert.equal(snapshot.pendingCount, 0);
  assert.equal(snapshot.conflictCount, 1);
  assert.equal(snapshot.operations[0].jobId, "job-create-conflict");
  assert.equal(snapshot.operations[0].status, "conflict");
  assert.equal(snapshot.operations[0].lastFailureType, "conflict");
  assert.equal(snapshot.operations[0].lastErrorCode, "conflict");
  assert.equal(snapshot.operations[0].lastError, "Conflict detected. Review the job and retry sync.");
});

test("offline queue persists sanitized error summaries without raw backend/runtime text leakage", async () => {
  const storage = createMemoryStorage();
  const storageKey = "sync-test-error-sanitization";
  const queue = createOfflineOperationQueue({
    storage,
    storageKey,
    now: () => Date.parse("2026-05-24T00:06:00.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSave(
    createJob("job-error-conflict"),
    { error: createStatusError(409, "Version conflict: backend internal detail") }
  );
  await queue.enqueueSave(
    createJob("job-error-internal"),
    { error: createStatusError(500, "InternalError: stack trace and database host") }
  );

  const operations = await readPersistedOperations(storage, storageKey);
  assert.equal(operations.length, 2);
  assert.equal(operations[0].lastErrorCode, "conflict");
  assert.equal(operations[0].lastError, "Conflict detected. Review the job and retry sync.");
  assert.equal(operations[1].lastErrorCode, "transient");
  assert.equal(operations[1].lastError, "Temporary sync issue. The app will retry automatically.");

  const persistedRaw = JSON.stringify(operations);
  assert.equal(persistedRaw.includes("Version conflict: backend internal detail"), false);
  assert.equal(persistedRaw.includes("InternalError: stack trace and database host"), false);
});

test("offline queue persists minimized allowlisted job payload only", async () => {
  const storage = createMemoryStorage();
  const storageKey = "sync-test-payload-min";
  const queue = createOfflineOperationQueue({
    storage,
    storageKey,
    now: () => Date.parse("2026-05-24T00:06:30.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSave(createJob("job-minimized", {
    rawTranscript: "HIGHLY_SENSITIVE_TRANSCRIPT",
    localCacheOnly: "should-not-persist",
    diagnosticBlob: {
      token: "secret-token"
    },
    customer: {
      name: "Alex Customer",
      phone: "+15550001111",
      address: "42 Service Lane",
      email: "alex@example.com",
      extraField: "ignore-me"
    }
  }));

  const operations = await readPersistedOperations(storage, storageKey);
  assert.equal(operations.length, 1);
  const persistedJob = operations[0].job;
  assert.ok(persistedJob && typeof persistedJob === "object");
  assert.equal(persistedJob.id, "job-minimized");
  assert.equal(Object.prototype.hasOwnProperty.call(persistedJob, "rawTranscript"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(persistedJob, "localCacheOnly"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(persistedJob, "diagnosticBlob"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(persistedJob.customer, "extraField"), false);

  const persistedRaw = JSON.stringify(operations);
  assert.equal(persistedRaw.includes("HIGHLY_SENSITIVE_TRANSCRIPT"), false);
  assert.equal(persistedRaw.includes("secret-token"), false);
});

test("offline queue prunes expired operations using TTL controls", async () => {
  const storage = createMemoryStorage();
  const storageKey = "sync-test-ttl";
  let clock = Date.parse("2026-05-24T00:10:00.000Z");

  const queueA = createOfflineOperationQueue({
    storage,
    storageKey,
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000,
    operationTtlMs: 60_000
  });

  await queueA.enqueueSave(createJob("job-ttl-old"));

  clock += 60_001;
  const queueB = createOfflineOperationQueue({
    storage,
    storageKey,
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000,
    operationTtlMs: 60_000
  });

  const rehydrated = await queueB.hydrate();
  assert.equal(rehydrated.totalCount, 0);
  assert.equal(rehydrated.pendingCount, 0);
  assert.equal(rehydrated.conflictCount, 0);
});

test("offline queue does not let a corrupted queuedAt make an operation permanently TTL-immune (M17)", async () => {
  // Regression test for a nit deferred from PR #51: "a corrupted timestamp
  // makes a queued op permanently TTL-immune." toTimestampMs() fell back to
  // Date.now() whenever it couldn't parse a stored value. That fallback runs
  // on every load (normalizeOperation calls it on queuedAt), so a queuedAt
  // that got corrupted on disk (a partial write, manual tampering, a future
  // storage-schema bug) didn't just lose its original enqueue time - it
  // looked freshly-queued forever, on every single rehydrate, which means
  // pruneOperationsForRetention's TTL check (queuedAtMs < cutoffMs) could
  // never fire for it. The operation would sit in the queue forever, past
  // any TTL, past the max-operation cap eventually pushing out real work.
  const storage = createMemoryStorage();
  const storageKey = "sync-test-corrupted-queued-at";
  let clock = Date.parse("2026-05-24T00:15:00.000Z");

  const queueA = createOfflineOperationQueue({
    storage,
    storageKey,
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000,
    operationTtlMs: 60_000
  });
  await queueA.enqueueSave(createJob("job-corrupted-timestamp"));

  // Simulate on-disk corruption of just the timestamp field, as could
  // happen from a partial write or a future schema change - the rest of the
  // record is intact.
  const raw = await storage.getItem(storageKey);
  const parsed = JSON.parse(raw);
  parsed.operations[0].queuedAt = "not-a-valid-timestamp";
  await storage.setItem(storageKey, JSON.stringify(parsed));

  // Advance well past the TTL and rehydrate repeatedly, simulating the app
  // being reopened many times over many days.
  for (let i = 0; i < 5; i += 1) {
    clock += 60_001;
    const queue = createOfflineOperationQueue({
      storage,
      storageKey,
      now: () => clock,
      baseBackoffMs: 1000,
      maxBackoffMs: 8000,
      operationTtlMs: 60_000
    });
    await queue.hydrate();
  }

  const finalQueue = createOfflineOperationQueue({
    storage,
    storageKey,
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000,
    operationTtlMs: 60_000
  });
  const finalSnapshot = await finalQueue.hydrate();
  assert.equal(finalSnapshot.totalCount, 0, "operation with a corrupted queuedAt must eventually be pruned by TTL, not persist forever");
});

test("offline queue enforces max-operation cap and preserves FIFO order for retained items", async () => {
  const storage = createMemoryStorage();
  let clock = Date.parse("2026-05-24T00:11:00.000Z");
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-max-cap",
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000,
    maxOperations: 2
  });

  await queue.enqueueSave(createJob("job-cap-a"));
  clock += 1;
  await queue.enqueueSave(createJob("job-cap-b"));
  clock += 1;
  const snapshot = await queue.enqueueSave(createJob("job-cap-c"));

  assert.equal(snapshot.totalCount, 2);
  assert.deepEqual(
    snapshot.operations.map((operation) => operation.jobId),
    ["job-cap-b", "job-cap-c"]
  );
});

test("offline queue clears conflicts for one job id and persists the updated snapshot", async () => {
  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-clear-job",
    now: () => Date.parse("2026-05-24T00:07:00.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSave(
    createJob("job-clear-a"),
    { error: createStatusError(409, "Version conflict on job A") }
  );
  await queue.enqueueSend(createJob("job-clear-a"), "Pending follow-up");
  await queue.enqueueSave(
    createJob("job-clear-b"),
    { error: createStatusError(409, "Version conflict on job B") }
  );

  const cleared = await queue.clearJobConflicts("job-clear-a");
  assert.equal(cleared.removedCount, 1);
  assert.equal(cleared.totalCount, 2);
  assert.equal(cleared.pendingCount, 1);
  assert.equal(cleared.conflictCount, 1);
  assert.equal(
    cleared.operations.some((operation) => operation.jobId === "job-clear-a" && operation.status === "conflict"),
    false
  );

  const queueRehydrated = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-clear-job",
    now: () => Date.parse("2026-05-24T00:07:30.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });
  const rehydrated = await queueRehydrated.hydrate();
  assert.equal(rehydrated.totalCount, 2);
  assert.equal(rehydrated.pendingCount, 1);
  assert.equal(rehydrated.conflictCount, 1);
});

test("offline queue clears conflicts globally and preserves pending operations", async () => {
  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-clear-all",
    now: () => Date.parse("2026-05-24T00:08:00.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSave(
    createJob("job-clear-all-a"),
    { error: createStatusError(409, "Version conflict A") }
  );
  await queue.enqueueSend(
    createJob("job-clear-all-b"),
    "Pending customer message",
    { error: createStatusError(503, "Service unavailable") }
  );
  await queue.enqueueSave(
    createJob("job-clear-all-c"),
    { error: createStatusError(409, "Version conflict C") }
  );

  const cleared = await queue.clearAllConflicts();
  assert.equal(cleared.removedCount, 2);
  assert.equal(cleared.totalCount, 1);
  assert.equal(cleared.pendingCount, 1);
  assert.equal(cleared.conflictCount, 0);
  assert.equal(cleared.operations[0].jobId, "job-clear-all-b");
  assert.equal(cleared.operations[0].status, "pending");

  const persisted = await storage.getItem("sync-test-clear-all");
  assert.ok(persisted && persisted.includes("job-clear-all-b"));

  const queueRehydrated = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-clear-all",
    now: () => Date.parse("2026-05-24T00:08:30.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });
  const rehydrated = await queueRehydrated.hydrate();
  assert.equal(rehydrated.totalCount, 1);
  assert.equal(rehydrated.pendingCount, 1);
  assert.equal(rehydrated.conflictCount, 0);
});

test("offline queue clearAllOperations removes pending and conflict entries", async () => {
  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-clear-all-operations",
    now: () => Date.parse("2026-05-24T00:09:00.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSave(
    createJob("job-clear-ops-a"),
    { error: createStatusError(503, "Service unavailable") }
  );
  await queue.enqueueSend(
    createJob("job-clear-ops-b"),
    "Pending customer message",
    { error: createStatusError(409, "Version conflict B") }
  );

  const cleared = await queue.clearAllOperations();
  assert.equal(cleared.removedCount, 2);
  assert.equal(cleared.totalCount, 0);
  assert.equal(cleared.pendingCount, 0);
  assert.equal(cleared.conflictCount, 0);

  const queueRehydrated = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-clear-all-operations",
    now: () => Date.parse("2026-05-24T00:09:30.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });
  const rehydrated = await queueRehydrated.hydrate();
  assert.equal(rehydrated.totalCount, 0);
  assert.equal(rehydrated.pendingCount, 0);
  assert.equal(rehydrated.conflictCount, 0);
});

test("offline queue syncContext preserves retries when unchanged and clears on auth-context change", async () => {
  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-auth-context",
    now: () => Date.parse("2026-05-24T00:09:45.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  const initialSync = await queue.syncContext("https://api-a|org-a|token-a");
  assert.equal(initialSync.contextChanged, true);
  assert.equal(initialSync.removedCount, 0);
  assert.equal(initialSync.totalCount, 0);

  await queue.enqueueSave(
    createJob("job-context-a"),
    { error: createStatusError(503, "Transient sync issue") }
  );
  await queue.enqueueSend(
    createJob("job-context-b"),
    "Pending customer message",
    { error: createStatusError(409, "Version conflict before switch") }
  );

  const sameContextSync = await queue.syncContext("https://api-a|org-a|token-a");
  assert.equal(sameContextSync.contextChanged, false);
  assert.equal(sameContextSync.removedCount, 0);
  assert.equal(sameContextSync.totalCount, 2);
  assert.equal(sameContextSync.pendingCount, 1);
  assert.equal(sameContextSync.conflictCount, 1);

  const switchedContext = await queue.syncContext("https://api-b|org-b|token-b");
  assert.equal(switchedContext.contextChanged, true);
  assert.equal(switchedContext.removedCount, 2);
  assert.equal(switchedContext.totalCount, 0);
  assert.equal(switchedContext.pendingCount, 0);
  assert.equal(switchedContext.conflictCount, 0);

  await queue.enqueueSave(
    createJob("job-context-c"),
    { error: createStatusError(503, "Transient sync issue after switch") }
  );
  const signOutContext = await queue.syncContext("");
  assert.equal(signOutContext.contextChanged, true);
  assert.equal(signOutContext.removedCount, 1);
  assert.equal(signOutContext.totalCount, 0);
});

test("offline queue flush is in-order and uses exponential backoff after transient failure", async () => {
  const storage = createMemoryStorage();
  let clock = Date.parse("2026-05-24T00:00:00.000Z");
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-backoff",
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSave(createJob("job-save-1"));
  await queue.enqueueSend(createJob("job-send-1"), "Customer message");

  const callOrder = [];
  const firstFlush = await queue.flush({
    runSave: async () => {
      callOrder.push("save");
      throw createStatusError(503, "Temporary outage");
    },
    runSend: async () => {
      callOrder.push("send");
      return { job: createJob("job-send-1", { status: "approved" }) };
    }
  });

  assert.deepEqual(callOrder, ["save"]);
  assert.equal(firstFlush.attemptedCount, 1);
  assert.equal(firstFlush.blockedReason, "backoff");
  assert.equal(firstFlush.pendingCount, 2);
  assert.equal(firstFlush.conflictCount, 0);

  clock += 999;
  const secondFlush = await queue.flush({
    runSave: async () => ({ job: createJob("job-save-1") }),
    runSend: async () => ({ job: createJob("job-send-1", { status: "approved" }) })
  });
  assert.equal(secondFlush.attemptedCount, 0);
  assert.equal(secondFlush.blockedReason, "backoff");

  clock += 1;
  const successOrder = [];
  const thirdFlush = await queue.flush({
    runSave: async ({ job }) => {
      successOrder.push(`save:${job.id}`);
      return { job: createJob(job.id, { summary: "saved" }) };
    },
    runSend: async ({ job }) => {
      successOrder.push(`send:${job.id}`);
      return { job: createJob(job.id, { status: "approved" }) };
    }
  });

  assert.deepEqual(successOrder, ["save:job-save-1", "send:job-send-1"]);
  assert.equal(thirdFlush.totalCount, 0);
  assert.equal(thirdFlush.pendingCount, 0);
  assert.equal(thirdFlush.conflictCount, 0);
  assert.equal(thirdFlush.appliedJobs.length, 2);
});

test("offline queue does not drop a save enqueued while a flush is in flight", async () => {
  const storage = createMemoryStorage();
  const now = () => Date.parse("2026-05-24T00:00:00.000Z");
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-race",
    now,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSend(createJob("job-1"), "Send message");

  let releaseSend;
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve;
  });

  const flushPromise = queue.flush({
    runSave: async () => ({ job: createJob("job-save-noop") }),
    runSend: async ({ job }) => {
      await sendGate;
      return { job: createJob(job.id, { status: "sent" }) };
    }
  });

  // While the flush's send handler is still in flight (network call not yet
  // resolved), enqueue a second operation for a different job. This used to
  // be silently discarded: flush() snapshotted `state.operations` up front
  // and unconditionally overwrote `state` with its own stale copy once it
  // finished, wiping out anything enqueued in the meantime -- even though
  // the UI reports "Changes queued for retry" and treats the save as
  // accepted.
  const enqueuePromise = queue.enqueueSave(createJob("job-2"));

  releaseSend();
  const [flushResult] = await Promise.all([flushPromise, enqueuePromise]);

  assert.equal(flushResult.attemptedCount, 1);

  const snapshot = await queue.getSnapshot();
  assert.deepEqual(snapshot.operations.map((operation) => operation.jobId), ["job-2"]);

  const persistedOps = await readPersistedOperations(storage, "sync-test-race");
  assert.deepEqual(persistedOps.map((operation) => operation.jobId), ["job-2"]);
});

test("offline queue does not execute a queued operation twice from overlapping flush calls", async () => {
  const storage = createMemoryStorage();
  const now = () => Date.parse("2026-05-24T00:00:00.000Z");
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-double-flush",
    now,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSend(createJob("job-1"), "Send message");

  const sendCalls = [];
  const runHandlers = {
    runSave: async () => ({ job: createJob("job-save-noop") }),
    runSend: async ({ job }) => {
      sendCalls.push(job.id);
      return { job: createJob(job.id, { status: "sent" }) };
    }
  };

  // Simulates the auto-flush timer racing the manual "Retry Queue" action --
  // previously both flush() calls read the same queue snapshot concurrently
  // and each independently replayed the same send, so a customer could
  // receive two texts for one queued action.
  const [firstFlush, secondFlush] = await Promise.all([
    queue.flush(runHandlers),
    queue.flush(runHandlers)
  ]);

  assert.equal(sendCalls.length, 1);
  assert.equal(firstFlush.attemptedCount + secondFlush.attemptedCount, 1);

  const snapshot = await queue.getSnapshot();
  assert.equal(snapshot.totalCount, 0);
});

test("offline queue classifies 409 as conflict and requires manual retry to replay", async () => {
  const storage = createMemoryStorage();
  let clock = Date.parse("2026-05-24T00:10:00.000Z");
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-conflict",
    now: () => clock,
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSend(createJob("job-conflict-1"), "Customer message");

  const conflictFlush = await queue.flush({
    runSave: async ({ job }) => ({ job }),
    runSend: async () => {
      throw createStatusError(409, "Version conflict");
    }
  });

  assert.equal(conflictFlush.pendingCount, 0);
  assert.equal(conflictFlush.conflictCount, 1);
  assert.equal(conflictFlush.blockedReason, "conflict");
  assert.equal(conflictFlush.operations[0].status, "conflict");
  assert.equal(conflictFlush.operations[0].lastFailureType, "conflict");

  const blockedFlush = await queue.flush({
    runSave: async ({ job }) => ({ job }),
    runSend: async ({ job }) => ({ job })
  });
  assert.equal(blockedFlush.attemptedCount, 0);
  assert.equal(blockedFlush.blockedReason, "conflict");

  await queue.retryNow({ jobId: "job-conflict-1" });
  const replayFlush = await queue.flush({
    force: true,
    runSave: async ({ job }) => ({ job }),
    runSend: async ({ job }) => ({ job: createJob(job.id, { status: "approved" }) })
  });

  assert.equal(replayFlush.totalCount, 0);
  assert.equal(replayFlush.pendingCount, 0);
  assert.equal(replayFlush.conflictCount, 0);
  assert.equal(replayFlush.appliedJobs.length, 1);
});

test("offline queue global retryNow re-arms pending ops but leaves conflicts alone (M17)", async () => {
  // Regression for the list-level "Retry Queue" surprise: calling retryNow()
  // with no jobId used to flip every conflicted operation back to pending,
  // so one tap on the job list could silently re-fire conflicted jobs for
  // every customer. Conflicts must stay blocked until an explicit per-job
  // retry (or clear).
  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-global-retry-scopes-conflicts"
  });

  await queue.enqueueSend(createJob("job-conflict-a"), "Conflict A");
  await queue.flush({
    runSave: async ({ job }) => ({ job }),
    runSend: async () => {
      throw createStatusError(409, "Version conflict A");
    }
  });

  await queue.enqueueSend(createJob("job-pending-b"), "Pending B");
  // Force the pending op into backoff so retryNow has something to re-arm.
  await queue.flush({
    runSave: async ({ job }) => ({ job }),
    runSend: async ({ job }) => {
      if (job.id === "job-pending-b") {
        throw createStatusError(503, "Temporary outage");
      }
      return { job };
    }
  });

  const before = await queue.getSnapshot();
  assert.equal(before.conflictCount, 1);
  assert.equal(before.pendingCount, 1);
  assert.equal(
    before.operations.find((operation) => operation.jobId === "job-conflict-a")?.status,
    "conflict"
  );

  const afterGlobalRetry = await queue.retryNow();
  assert.equal(
    afterGlobalRetry.operations.find((operation) => operation.jobId === "job-conflict-a")?.status,
    "conflict",
    "global retry must not re-arm conflict entries"
  );
  assert.equal(
    afterGlobalRetry.operations.find((operation) => operation.jobId === "job-pending-b")?.status,
    "pending"
  );

  const afterJobRetry = await queue.retryNow({ jobId: "job-conflict-a" });
  assert.equal(
    afterJobRetry.operations.find((operation) => operation.jobId === "job-conflict-a")?.status,
    "pending",
    "per-job retry is allowed to re-arm a conflict"
  );
});

test("offline queue reports nextRetryAt from the backed-off head operation, not an unrelated later-queued one (M16)", async () => {
  // Regression test for a nit deferred from PR #51: "queue retry effect can
  // re-arm every 250ms on a stuck head operation." The queue is strictly
  // FIFO -- flush() always starts at index 0 and stops at the first
  // operation that isn't ready yet -- so nextRetryAt is supposed to tell a
  // scheduler "here's when the queue can next make progress." Before this
  // fix, nextRetryAt took the *minimum* nextAttemptAt across every pending
  // operation. A freshly-enqueued operation with no failure of its own yet
  // is immediately "due" (nextAttemptAt = its own enqueue time), so once the
  // head operation failed and backed off into the future, a second,
  // never-yet-attempted operation behind it made nextRetryAt look like "now"
  // -- even though the head, not that second operation, is what's actually
  // blocking progress and won't be retried for seconds.
  const storage = createMemoryStorage();
  let clock = Date.parse("2026-05-24T00:12:00.000Z");
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "sync-test-head-of-line-retry",
    now: () => clock,
    baseBackoffMs: 2000,
    maxBackoffMs: 8000
  });

  await queue.enqueueSend(createJob("job-head-stuck"), "First message");

  const stuckFlush = await queue.flush({
    runSave: async ({ job }) => ({ job }),
    runSend: async () => {
      throw createStatusError(503, "Temporary outage");
    }
  });
  assert.equal(stuckFlush.blockedReason, "backoff");
  assert.equal(stuckFlush.operations[0].jobId, "job-head-stuck");
  const headNextAttemptAt = stuckFlush.operations[0].nextAttemptAt;
  assert.equal(Date.parse(headNextAttemptAt), clock + 2000, "head should back off by baseBackoffMs after one transient failure");

  // A brand-new operation is queued right behind the stuck head. It has no
  // failure of its own, so its own nextAttemptAt is "now" -- due
  // immediately -- but flush() can never reach it while the head is stuck.
  const afterEnqueue = await queue.enqueueSave(createJob("job-behind-stuck-head"));
  assert.equal(afterEnqueue.operations[1].jobId, "job-behind-stuck-head");
  assert.equal(Date.parse(afterEnqueue.operations[1].nextAttemptAt), clock);

  assert.equal(
    afterEnqueue.nextRetryAt,
    headNextAttemptAt,
    "nextRetryAt must reflect the blocking head operation, not the later operation's earlier-but-unreachable due time"
  );
});

test("offline sync error classification keeps conflict separate from transient failures", () => {
  const conflict = classifyOfflineSyncError(createStatusError(409, "Conflict"));
  const auth = classifyOfflineSyncError(createStatusError(401, "Unauthorized"));
  const transient = classifyOfflineSyncError(createStatusError(503, "Service unavailable"));
  const network = classifyOfflineSyncError(new TypeError("Network request failed"));
  const fatal = classifyOfflineSyncError(createStatusError(422, "Validation error"));

  assert.equal(conflict.type, "conflict");
  assert.equal(conflict.code, "conflict");
  assert.equal(auth.type, "fatal");
  assert.equal(auth.code, "auth");
  assert.equal(transient.type, "transient");
  assert.equal(transient.code, "transient");
  assert.equal(network.type, "transient");
  assert.equal(network.code, "transient");
  assert.equal(fatal.type, "fatal");
  assert.equal(fatal.code, "fatal");
});
