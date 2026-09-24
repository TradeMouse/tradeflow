import { sanitizeString } from "../utils/sanitize.js";

const DEFAULT_STORAGE_KEY = "tradeflow_mobile_offline_queue_v1";
const DEFAULT_BASE_BACKOFF_MS = 2000;
const DEFAULT_MAX_BACKOFF_MS = 120000;
const DEFAULT_OPERATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_OPERATIONS = 200;

const OPERATION_KIND = Object.freeze({
  SAVE: "save",
  SEND: "send"
});

const OPERATION_STATUS = Object.freeze({
  PENDING: "pending",
  CONFLICT: "conflict"
});

const FAILURE_TYPE = Object.freeze({
  NONE: "",
  TRANSIENT: "transient",
  CONFLICT: "conflict",
  FATAL: "fatal"
});

const FAILURE_CODE = Object.freeze({
  NONE: "",
  AUTH: "auth",
  TRANSIENT: "transient",
  CONFLICT: "conflict",
  FATAL: "fatal"
});

export const OFFLINE_OPERATION_QUEUE_STORAGE_KEY = DEFAULT_STORAGE_KEY;

export function createOfflineOperationQueue({
  storage,
  storageKey = DEFAULT_STORAGE_KEY,
  now = () => Date.now(),
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  operationTtlMs = DEFAULT_OPERATION_TTL_MS,
  maxOperations = DEFAULT_MAX_OPERATIONS
} = {}) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    throw new Error("Offline queue storage adapter requires getItem and setItem functions.");
  }

  const resolvedStorageKey = sanitizeString(storageKey, DEFAULT_STORAGE_KEY);
  const resolvedNow = typeof now === "function" ? now : () => Date.now();
  const resolvedBaseBackoffMs = Math.max(250, toNumberOrDefault(baseBackoffMs, DEFAULT_BASE_BACKOFF_MS));
  const resolvedMaxBackoffMs = Math.max(
    resolvedBaseBackoffMs,
    toNumberOrDefault(maxBackoffMs, DEFAULT_MAX_BACKOFF_MS)
  );
  const resolvedOperationTtlMs = Math.max(60_000, toNumberOrDefault(operationTtlMs, DEFAULT_OPERATION_TTL_MS));
  const resolvedMaxOperations = Math.max(1, toNumberOrDefault(maxOperations, DEFAULT_MAX_OPERATIONS));

  let hydrated = false;
  let state = createEmptyState();
  // All state-mutating work below (hydrate's initial load, enqueue, retry,
  // clear, syncContext, flush) is serialized through this single-task chain.
  // Previously enqueueOperation and flush both read-modified-wrote `state`
  // independently with no lock: an enqueue landing while a flush was
  // in-flight was silently discarded (flush's stale snapshot overwrote it on
  // write-back), and two overlapping flushes could each replay the same
  // operations against the same network handlers. Running every mutation
  // through withExclusiveLock makes each one atomic relative to the others.
  let lockChain = Promise.resolve();

  function withExclusiveLock(task) {
    const result = lockChain.then(task, task);
    lockChain = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  return {
    hydrate,
    getSnapshot,
    enqueueSave,
    enqueueSend,
    retryNow,
    clearJobConflicts,
    clearAllConflicts,
    clearAllOperations,
    syncContext,
    flush
  };

  async function hydrate() {
    if (hydrated) {
      return buildSnapshot(state);
    }

    return withExclusiveLock(async () => {
      if (hydrated) {
        return buildSnapshot(state);
      }

      const restored = await readState(storage, resolvedStorageKey);
      state = restored.state;
      const retention = pruneOperationsForRetention(state.operations, {
        nowMs: toTimestampMs(resolvedNow()),
        ttlMs: resolvedOperationTtlMs,
        maxOperations: resolvedMaxOperations
      });
      if (retention.changed) {
        state = {
          ...state,
          operations: retention.operations
        };
      }
      if (restored.needsRewrite || retention.changed) {
        await persistState(storage, resolvedStorageKey, state);
      }
      hydrated = true;
      return buildSnapshot(state);
    });
  }

  async function getSnapshot() {
    await hydrate();
    return buildSnapshot(state);
  }

  async function enqueueSave(job, { error } = {}) {
    return enqueueOperation({
      kind: OPERATION_KIND.SAVE,
      job,
      customerMessage: "",
      error
    });
  }

  async function enqueueSend(job, customerMessage, { error } = {}) {
    return enqueueOperation({
      kind: OPERATION_KIND.SEND,
      job,
      customerMessage,
      error
    });
  }

  async function enqueueOperation({ kind, job, customerMessage, error }) {
    await hydrate();

    const jobId = sanitizeString(job?.id, "");
    if (!jobId) {
      throw new Error("Offline queue operations require a job with a valid id.");
    }

    return withExclusiveLock(async () => {
      const timestampMs = toTimestampMs(resolvedNow());
      const failure = error
        ? classifyOfflineSyncError(error)
        : {
          type: FAILURE_TYPE.NONE,
          code: FAILURE_CODE.NONE,
          status: 0,
          message: ""
        };
      const attemptCount = error ? 1 : 0;
      const nextAttemptAtMs = failure.type === FAILURE_TYPE.TRANSIENT
        ? timestampMs + computeBackoffDelayMs(attemptCount, resolvedBaseBackoffMs, resolvedMaxBackoffMs)
        : timestampMs;

      const operation = {
        id: buildOperationId(kind, jobId, timestampMs),
        kind,
        jobId,
        job: createPersistedJobSnapshot(job, jobId, timestampMs),
        customerMessage: sanitizeString(customerMessage, ""),
        status: failure.type === FAILURE_TYPE.CONFLICT || failure.type === FAILURE_TYPE.FATAL
          ? OPERATION_STATUS.CONFLICT
          : OPERATION_STATUS.PENDING,
        attemptCount,
        queuedAt: toIso(timestampMs),
        nextAttemptAt: toIso(nextAttemptAtMs),
        lastAttemptAt: error ? toIso(timestampMs) : "",
        lastError: failure.message,
        lastErrorCode: failure.code,
        lastFailureType: failure.type,
        lastStatus: failure.status
      };

      const nextState = {
        ...state,
        operations: [...state.operations, operation]
      };
      const retention = pruneOperationsForRetention(nextState.operations, {
        nowMs: timestampMs,
        ttlMs: resolvedOperationTtlMs,
        maxOperations: resolvedMaxOperations
      });
      state = {
        ...nextState,
        operations: retention.operations
      };
      await persistState(storage, resolvedStorageKey, state);
      return buildSnapshot(state);
    });
  }

  async function retryNow({ jobId } = {}) {
    await hydrate();

    return withExclusiveLock(async () => {
      const filterJobId = sanitizeString(jobId, "");
      const timestamp = toIso(toTimestampMs(resolvedNow()));
      let changed = false;

      const nextOperations = state.operations.map((operation) => {
        if (filterJobId && operation.jobId !== filterJobId) {
          return operation;
        }

        // List-level "Retry Queue" (no jobId) only re-arms pending ops.
        // Conflict entries need an explicit per-job retry so a global tap
        // cannot silently reset every conflicted job at once (M17).
        if (!filterJobId && operation.status === OPERATION_STATUS.CONFLICT) {
          return operation;
        }

        changed = true;
        return {
          ...operation,
          status: OPERATION_STATUS.PENDING,
          nextAttemptAt: timestamp,
          lastError: operation.lastError,
          lastFailureType: operation.lastFailureType
        };
      });

      if (changed) {
        state = {
          ...state,
          operations: nextOperations
        };
        await persistState(storage, resolvedStorageKey, state);
      }

      return buildSnapshot(state);
    });
  }

  async function clearJobConflicts(jobId) {
    const filterJobId = sanitizeString(jobId, "");
    if (!filterJobId) {
      const snapshot = await getSnapshot();
      return {
        ...snapshot,
        removedCount: 0
      };
    }

    return clearConflicts((operation) => (
      operation.status === OPERATION_STATUS.CONFLICT
      && operation.jobId === filterJobId
    ));
  }

  async function clearAllConflicts() {
    return clearConflicts((operation) => operation.status === OPERATION_STATUS.CONFLICT);
  }

  async function clearAllOperations() {
    return clearOperations(() => true);
  }

  async function syncContext(contextFingerprint) {
    await hydrate();

    return withExclusiveLock(async () => {
      const nextContextFingerprint = normalizeContextFingerprint(contextFingerprint);
      const currentContextFingerprint = normalizeContextFingerprint(state.contextFingerprint);
      if (currentContextFingerprint === nextContextFingerprint) {
        const snapshot = buildSnapshot(state);
        return {
          ...snapshot,
          removedCount: 0,
          contextChanged: false
        };
      }

      const removedCount = state.operations.length;
      state = {
        ...state,
        contextFingerprint: nextContextFingerprint,
        operations: []
      };
      await persistState(storage, resolvedStorageKey, state);

      const snapshot = buildSnapshot(state);
      return {
        ...snapshot,
        removedCount,
        contextChanged: true
      };
    });
  }

  async function clearConflicts(shouldRemoveOperation) {
    return clearOperations(shouldRemoveOperation);
  }

  async function clearOperations(shouldRemoveOperation) {
    await hydrate();

    return withExclusiveLock(async () => {
      const nextOperations = [];
      let removedCount = 0;

      for (const operation of state.operations) {
        if (shouldRemoveOperation(operation)) {
          removedCount += 1;
          continue;
        }
        nextOperations.push(operation);
      }

      if (removedCount > 0) {
        state = {
          ...state,
          operations: nextOperations
        };
        await persistState(storage, resolvedStorageKey, state);
      }

      const snapshot = buildSnapshot(state);
      return {
        ...snapshot,
        removedCount
      };
    });
  }

  async function flush({
    runSave,
    runSend,
    force = false
  } = {}) {
    await hydrate();

    if (typeof runSave !== "function" || typeof runSend !== "function") {
      throw new Error("Offline queue flush requires runSave and runSend handlers.");
    }

    return withExclusiveLock(() => runFlush({ runSave, runSend, force }));
  }

  async function runFlush({ runSave, runSend, force }) {
    const handlers = {
      [OPERATION_KIND.SAVE]: runSave,
      [OPERATION_KIND.SEND]: runSend
    };
    const timestampMs = toTimestampMs(resolvedNow());
    const retention = pruneOperationsForRetention(state.operations, {
      nowMs: timestampMs,
      ttlMs: resolvedOperationTtlMs,
      maxOperations: resolvedMaxOperations
    });
    if (retention.changed) {
      state = {
        ...state,
        operations: retention.operations
      };
      await persistState(storage, resolvedStorageKey, state);
    }
    const operations = state.operations.slice();
    const nextOperations = [];
    const appliedJobs = [];

    let attemptedCount = 0;
    let blockedReason = "";
    let changed = false;
    let index = 0;

    while (index < operations.length) {
      const operation = operations[index];
      const dueAtMs = toTimestampMs(operation.nextAttemptAt);
      const isConflict = operation.status === OPERATION_STATUS.CONFLICT;
      const shouldDeferForBackoff = !force && dueAtMs > timestampMs;

      if (isConflict && !force) {
        blockedReason = "conflict";
        nextOperations.push(operation, ...operations.slice(index + 1));
        break;
      }

      if (shouldDeferForBackoff) {
        blockedReason = "backoff";
        nextOperations.push(operation, ...operations.slice(index + 1));
        break;
      }

      const executeOperation = force && isConflict
        ? {
          ...operation,
          status: OPERATION_STATUS.PENDING,
          nextAttemptAt: toIso(timestampMs)
        }
        : operation;

      attemptedCount += 1;

      try {
        const handler = handlers[executeOperation.kind];
        const result = await handler({
          id: executeOperation.id,
          kind: executeOperation.kind,
          jobId: executeOperation.jobId,
          job: cloneValue(executeOperation.job),
          customerMessage: sanitizeString(executeOperation.customerMessage, "")
        });
        const nextJob = extractJobFromOperationResult(result);
        if (nextJob) {
          appliedJobs.push(nextJob);
        }
        changed = true;
        index += 1;
      } catch (error) {
        changed = true;
        const failure = classifyOfflineSyncError(error);
        const nextAttemptCount = Math.max(0, Number(executeOperation.attemptCount || 0)) + 1;
        const shouldMarkConflict = failure.type === FAILURE_TYPE.CONFLICT || failure.type === FAILURE_TYPE.FATAL;
        const nextAttemptAtMs = failure.type === FAILURE_TYPE.TRANSIENT
          ? timestampMs + computeBackoffDelayMs(nextAttemptCount, resolvedBaseBackoffMs, resolvedMaxBackoffMs)
          : timestampMs;

        nextOperations.push({
          ...executeOperation,
          status: shouldMarkConflict ? OPERATION_STATUS.CONFLICT : OPERATION_STATUS.PENDING,
          attemptCount: nextAttemptCount,
          nextAttemptAt: toIso(nextAttemptAtMs),
          lastAttemptAt: toIso(timestampMs),
          lastError: failure.message,
          lastErrorCode: failure.code,
          lastFailureType: failure.type,
          lastStatus: failure.status
        });

        blockedReason = shouldMarkConflict ? "conflict" : "backoff";
        nextOperations.push(...operations.slice(index + 1));
        break;
      }
    }

    if (index >= operations.length) {
      blockedReason = "";
    }

    if (changed) {
      state = {
        ...state,
        operations: nextOperations
      };
      await persistState(storage, resolvedStorageKey, state);
    }

    const snapshot = buildSnapshot(state);
    return {
      ...snapshot,
      attemptedCount,
      blockedReason,
      appliedJobs
    };
  }
}

export function classifyOfflineSyncError(error) {
  const status = parseStatus(error?.status);

  if (status === 401 || status === 403) {
    return {
      type: FAILURE_TYPE.FATAL,
      code: FAILURE_CODE.AUTH,
      status,
      message: failureCodeToSummary(FAILURE_CODE.AUTH)
    };
  }

  if (status === 409) {
    return {
      type: FAILURE_TYPE.CONFLICT,
      code: FAILURE_CODE.CONFLICT,
      status,
      message: failureCodeToSummary(FAILURE_CODE.CONFLICT)
    };
  }

  if (isTransientStatus(status) || isLikelyTransientError(error)) {
    return {
      type: FAILURE_TYPE.TRANSIENT,
      code: FAILURE_CODE.TRANSIENT,
      status,
      message: failureCodeToSummary(FAILURE_CODE.TRANSIENT)
    };
  }

  return {
    type: FAILURE_TYPE.FATAL,
    code: FAILURE_CODE.FATAL,
    status,
    message: failureCodeToSummary(FAILURE_CODE.FATAL)
  };
}

export function isRetryableSyncError(error) {
  return classifyOfflineSyncError(error).type === FAILURE_TYPE.TRANSIENT;
}

export function isConflictSyncError(error) {
  return classifyOfflineSyncError(error).type === FAILURE_TYPE.CONFLICT;
}

function createEmptyState() {
  return {
    version: 1,
    contextFingerprint: "",
    operations: []
  };
}

async function readState(storage, storageKey) {
  try {
    const raw = await storage.getItem(storageKey);
    if (!raw) {
      return {
        state: createEmptyState(),
        needsRewrite: false
      };
    }

    const parsed = JSON.parse(raw);
    const state = normalizeState(parsed);
    const normalizedPayload = JSON.stringify(state);
    return {
      state,
      needsRewrite: sanitizeString(raw, "") !== normalizedPayload
    };
  } catch {
    return {
      state: createEmptyState(),
      needsRewrite: false
    };
  }
}

async function persistState(storage, storageKey, state) {
  const payload = JSON.stringify(normalizeState(state));
  await storage.setItem(storageKey, payload);
}

function normalizeState(value) {
  const operations = Array.isArray(value?.operations)
    ? value.operations.map(normalizeOperation).filter(Boolean)
    : [];

  return {
    version: 1,
    contextFingerprint: normalizeContextFingerprint(value?.contextFingerprint),
    operations
  };
}

function normalizeContextFingerprint(value) {
  return sanitizeString(value, "");
}

function normalizeOperation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const kind = sanitizeString(value.kind, "");
  if (kind !== OPERATION_KIND.SAVE && kind !== OPERATION_KIND.SEND) {
    return null;
  }

  const jobId = sanitizeString(value.jobId, "");
  if (!jobId) {
    return null;
  }

  const status = sanitizeString(value.status, OPERATION_STATUS.PENDING);
  const normalizedStatus = status === OPERATION_STATUS.CONFLICT
    ? OPERATION_STATUS.CONFLICT
    : OPERATION_STATUS.PENDING;
  const lastStatus = parseStatus(value.lastStatus);
  const lastFailureType = normalizeFailureType(value.lastFailureType, lastStatus);
  const lastErrorCode = normalizeFailureCode(value.lastErrorCode, lastFailureType, lastStatus);

  return {
    id: sanitizeString(value.id, buildOperationId(kind, jobId, toTimestampMs(value.queuedAt))),
    kind,
    jobId,
    job: createPersistedJobSnapshot(value.job, jobId, toTimestampMs(value.queuedAt)),
    customerMessage: sanitizeString(value.customerMessage, ""),
    status: normalizedStatus,
    attemptCount: Math.max(0, Number(value.attemptCount || 0)),
    queuedAt: toIso(toTimestampMs(value.queuedAt)),
    nextAttemptAt: toIso(toTimestampMs(value.nextAttemptAt || value.queuedAt)),
    lastAttemptAt: sanitizeString(value.lastAttemptAt, ""),
    lastError: lastErrorCode ? failureCodeToSummary(lastErrorCode) : "",
    lastErrorCode,
    lastFailureType,
    lastStatus
  };
}

function buildSnapshot(state) {
  const operations = state.operations.map((operation) => ({
    id: operation.id,
    kind: operation.kind,
    jobId: operation.jobId,
    status: operation.status,
    attemptCount: operation.attemptCount,
    queuedAt: operation.queuedAt,
    nextAttemptAt: operation.nextAttemptAt,
    lastAttemptAt: operation.lastAttemptAt,
    lastError: operation.lastError,
    lastErrorCode: operation.lastErrorCode,
    lastFailureType: operation.lastFailureType,
    lastStatus: operation.lastStatus
  }));

  let pendingCount = 0;
  let conflictCount = 0;

  for (const operation of operations) {
    if (operation.status === OPERATION_STATUS.PENDING) {
      pendingCount += 1;
      continue;
    }

    if (operation.status === OPERATION_STATUS.CONFLICT) {
      conflictCount += 1;
    }
  }

  // The queue is strictly FIFO: flush() always starts at index 0 and stops
  // at the first operation that isn't ready yet (backoff) or needs manual
  // intervention (conflict) - see runFlush's `break` on `blockedReason`
  // above. So the one thing that governs when the *next* flush attempt can
  // make progress is the head operation, not whichever pending operation
  // happens to have the earliest nextAttemptAt. This used to take the
  // minimum nextAttemptAt across every pending operation instead: a
  // freshly-enqueued operation with no failure of its own yet is
  // immediately "due" (nextAttemptAt = its own enqueue time), so once the
  // head backed off into the future, any operation queued behind it made
  // nextRetryAt look like "now" - a scheduler consumer (App.js's auto-flush
  // effect) reading that value then re-armed a ~250ms timer over and over,
  // busy-looping on no-op flush attempts while the real blocker (the
  // backed-off head) went untouched until its own backoff finally elapsed.
  const head = operations[0];
  const nextRetryAt = head && head.status === OPERATION_STATUS.PENDING ? head.nextAttemptAt : "";

  return {
    totalCount: operations.length,
    pendingCount,
    conflictCount,
    nextRetryAt,
    operations
  };
}

function buildOperationId(kind, jobId, timestampMs) {
  return `${kind}-${jobId}-${timestampMs}`;
}

function computeBackoffDelayMs(attemptCount, baseBackoffMs, maxBackoffMs) {
  const exponent = Math.max(0, Number(attemptCount || 0) - 1);
  const delay = baseBackoffMs * (2 ** exponent);
  return Math.min(maxBackoffMs, delay);
}

function failureCodeToSummary(code) {
  if (code === FAILURE_CODE.AUTH) {
    return "Authentication required. Sign in and retry sync.";
  }
  if (code === FAILURE_CODE.CONFLICT) {
    return "Conflict detected. Review the job and retry sync.";
  }
  if (code === FAILURE_CODE.TRANSIENT) {
    return "Temporary sync issue. The app will retry automatically.";
  }
  if (code === FAILURE_CODE.FATAL) {
    return "Sync failed. Retry after reviewing job data.";
  }
  return "";
}

function normalizeFailureType(value, status) {
  const type = sanitizeString(value, "");
  if (
    type === FAILURE_TYPE.NONE
    || type === FAILURE_TYPE.TRANSIENT
    || type === FAILURE_TYPE.CONFLICT
    || type === FAILURE_TYPE.FATAL
  ) {
    return type;
  }

  if (status === 409) {
    return FAILURE_TYPE.CONFLICT;
  }

  if (status === 401 || status === 403) {
    return FAILURE_TYPE.FATAL;
  }

  if (isTransientStatus(status)) {
    return FAILURE_TYPE.TRANSIENT;
  }

  return status > 0 ? FAILURE_TYPE.FATAL : FAILURE_TYPE.NONE;
}

function normalizeFailureCode(value, failureType, status) {
  const code = sanitizeString(value, "");
  if (
    code === FAILURE_CODE.NONE
    || code === FAILURE_CODE.AUTH
    || code === FAILURE_CODE.TRANSIENT
    || code === FAILURE_CODE.CONFLICT
    || code === FAILURE_CODE.FATAL
  ) {
    return code;
  }

  if (status === 401 || status === 403) {
    return FAILURE_CODE.AUTH;
  }

  if (failureType === FAILURE_TYPE.CONFLICT) {
    return FAILURE_CODE.CONFLICT;
  }

  if (failureType === FAILURE_TYPE.TRANSIENT) {
    return FAILURE_CODE.TRANSIENT;
  }

  if (failureType === FAILURE_TYPE.FATAL) {
    return FAILURE_CODE.FATAL;
  }

  return FAILURE_CODE.NONE;
}

function createPersistedJobSnapshot(value, fallbackJobId, timestampMs = Date.now()) {
  const job = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const resolvedJobId = sanitizeString(job.id, sanitizeString(fallbackJobId, ""));

  return {
    id: resolvedJobId,
    customer: normalizeQueuedCustomer(job.customer),
    tradeType: sanitizeString(job.tradeType, ""),
    laborRate: normalizeQueuedNumber(job.laborRate),
    status: sanitizeString(job.status, "draft"),
    summary: sanitizeString(job.summary, ""),
    lineItems: normalizeQueuedLineItems(job.lineItems),
    recommendedFollowUp: sanitizeString(job.recommendedFollowUp, ""),
    customerMessage: sanitizeString(job.customerMessage, ""),
    createdAt: sanitizeString(job.createdAt, toIso(timestampMs)),
    photos: normalizeQueuedPhotos(job.photos)
  };
}

function normalizeQueuedCustomer(value) {
  const customer = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    name: sanitizeString(customer.name, ""),
    phone: sanitizeString(customer.phone, ""),
    address: sanitizeString(customer.address, ""),
    email: sanitizeString(customer.email, "")
  };
}

function normalizeQueuedLineItems(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    .map((entry) => ({
      description: sanitizeString(entry.description, ""),
      quantity: normalizeQueuedNumber(entry.quantity),
      unitPrice: normalizeQueuedNumber(entry.unitPrice)
    }));
}

function normalizeQueuedPhotos(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    .map((entry) => ({
      name: sanitizeString(entry.name, ""),
      url: sanitizeString(entry.url, "")
    }))
    .filter((entry) => entry.name || entry.url);
}

function normalizeQueuedNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return 0;
  }

  return numeric;
}

function pruneOperationsForRetention(operations, { nowMs, ttlMs, maxOperations }) {
  const sourceOperations = Array.isArray(operations) ? operations : [];
  const cutoffMs = nowMs - Math.max(0, Number(ttlMs || 0));
  const ttlRetained = [];
  let ttlPrunedCount = 0;

  for (const operation of sourceOperations) {
    const queuedAtMs = toTimestampMs(operation?.queuedAt);
    if (queuedAtMs < cutoffMs) {
      ttlPrunedCount += 1;
      continue;
    }
    ttlRetained.push(operation);
  }

  let overflowPrunedCount = 0;
  let retained = ttlRetained;
  if (retained.length > maxOperations) {
    overflowPrunedCount = retained.length - maxOperations;
    retained = retained.slice(overflowPrunedCount);
  }

  return {
    operations: retained,
    changed: ttlPrunedCount > 0 || overflowPrunedCount > 0,
    ttlPrunedCount,
    overflowPrunedCount
  };
}

function extractJobFromOperationResult(result) {
  const job = result && typeof result === "object" ? result.job : null;
  if (!job || typeof job !== "object" || Array.isArray(job)) {
    return null;
  }

  const jobId = sanitizeString(job.id, "");
  if (!jobId) {
    return null;
  }

  return cloneValue(job);
}

function isTransientStatus(status) {
  if (!status) {
    return false;
  }

  if (status === 408 || status === 425 || status === 429) {
    return true;
  }

  return status >= 500 && status <= 599;
}

function isLikelyTransientError(error) {
  if (!error) {
    return true;
  }

  if (error.name === "TypeError") {
    return true;
  }

  const message = sanitizeString(error?.message, "").toLowerCase();
  if (!message) {
    return true;
  }

  return message.includes("network")
    || message.includes("timeout")
    || message.includes("timed out")
    || message.includes("temporar")
    || message.includes("offline")
    || message.includes("failed to fetch");
}

function parseStatus(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return 0;
  }

  return Math.max(0, Math.round(numeric));
}

function toIso(value) {
  return new Date(toTimestampMs(value)).toISOString();
}

function toTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value);
  }

  const parsed = Date.parse(String(value || ""));
  if (Number.isFinite(parsed)) {
    return parsed;
  }

  // Fall back to the epoch, not "now". This value feeds normalizeOperation()
  // on every load (queuedAt/nextAttemptAt), which in turn feeds
  // pruneOperationsForRetention()'s TTL check. Falling back to Date.now()
  // made a corrupted/unparseable stored timestamp look freshly-queued on
  // every single rehydrate - permanently immune to TTL pruning, since
  // "queued right now" never ages past the cutoff. Treating an unparseable
  // timestamp as maximally old instead makes it eligible for cleanup on the
  // very next retention pass (and, for a corrupted nextAttemptAt, also reads
  // as immediately due - a safe outcome, since the alternative is silently
  // discarding real queued work).
  return 0;
}

function cloneValue(value) {
  if (value === undefined) {
    return undefined;
  }

  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return undefined;
  }
}

function toNumberOrDefault(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }

  return Math.max(0, Math.round(numeric));
}
