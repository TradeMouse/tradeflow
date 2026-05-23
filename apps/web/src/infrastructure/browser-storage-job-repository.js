import { JobStatus } from "../domain.js";

const DEFAULT_STORAGE_KEY = "tradeflow.jobs.v1";
const STORAGE_SCHEMA_VERSION = 2;
const TEXT_FIELD_LIMIT = 4_000;
const LARGE_TEXT_FIELD_LIMIT = 16_000;

const ENVELOPE_KEYS = Object.freeze(["version", "jobs"]);
const STORED_JOB_KEYS = Object.freeze([
  "id",
  "customer",
  "tradeType",
  "laborRate",
  "rawTranscript",
  "status",
  "summary",
  "lineItems",
  "recommendedFollowUp",
  "customerMessage",
  "createdAt"
]);
const LEGACY_JOB_KEYS = Object.freeze([
  "id",
  "customer",
  "tradeType",
  "laborRate",
  "rawTranscript",
  "photos",
  "status",
  "summary",
  "lineItems",
  "recommendedFollowUp",
  "customerMessage",
  "createdAt"
]);
const STORED_CUSTOMER_KEYS = Object.freeze(["name"]);
const STORED_LINE_ITEM_KEYS = Object.freeze(["description", "quantity", "unitPrice", "total"]);
const ALLOWED_STATUSES = new Set(Object.values(JobStatus));

export class BrowserStorageJobRepository {
  #storage;
  #storageKey;
  #onPersistenceStatusChange;
  #lastPersistenceStatus = createPersistenceStatus({
    attempted: false,
    persisted: true,
    reason: "initial_state"
  });
  #fallbackJobs = new Map();

  constructor({
    storage = globalThis.localStorage,
    storageKey = DEFAULT_STORAGE_KEY,
    onPersistenceStatusChange = () => {}
  } = {}) {
    this.#storage = storage;
    this.#storageKey = storageKey;
    this.#onPersistenceStatusChange = typeof onPersistenceStatusChange === "function"
      ? onPersistenceStatusChange
      : () => {};
  }

  async save(job) {
    const normalizedJob = normalizeRuntimeJob(job);
    if (!normalizedJob) {
      throw new TypeError("Invalid job payload");
    }

    const jobs = this.#readAll();
    jobs.set(normalizedJob.id, deepClone(normalizedJob));
    const persistence = this.#writeAll(jobs);
    this.#setPersistenceStatus(persistence);
    return withPersistenceResult(deepClone(normalizedJob), persistence);
  }

  async findById(id) {
    const jobs = this.#readAll();
    const job = jobs.get(id);
    return job ? deepClone(job) : null;
  }

  async list() {
    const jobs = this.#readAll();
    return Array.from(jobs.values()).map((job) => deepClone(job));
  }

  getPersistenceStatus() {
    return deepClone(this.#lastPersistenceStatus);
  }

  isPersistenceDegraded() {
    return this.#lastPersistenceStatus.degraded;
  }

  #readAll() {
    if (this.#fallbackJobs.size > 0) {
      return new Map(this.#fallbackJobs);
    }

    if (!this.#storage) {
      return new Map();
    }

    try {
      const raw = this.#storage.getItem(this.#storageKey);
      if (!raw) {
        return new Map();
      }

      const parsed = parsePersistedPayload(raw);
      if (!parsed.ok) {
        return this.#recoverFromCorruptPayload();
      }

      const jobs = new Map(parsed.jobs.map((job) => [job.id, job]));
      this.#fallbackJobs = new Map(jobs);

      if (parsed.needsRewrite) {
        this.#writePersistedJobs(jobs);
      }

      return jobs;
    } catch {
      return new Map(this.#fallbackJobs);
    }
  }

  #writeAll(jobs) {
    this.#fallbackJobs = new Map(jobs);

    if (!this.#storage) {
      return {
        attempted: false,
        persisted: false,
        reason: "storage_unavailable"
      };
    }

    return this.#writePersistedJobs(jobs);
  }

  #writePersistedJobs(jobs) {
    const payload = JSON.stringify({
      version: STORAGE_SCHEMA_VERSION,
      jobs: Array.from(jobs.values())
        .map((job) => toPersistedRecord(job))
        .filter(Boolean)
    });

    try {
      this.#storage.setItem(this.#storageKey, payload);
      return {
        attempted: true,
        persisted: true,
        reason: "durable"
      };
    } catch {
      // Keep an in-memory mirror when persistent storage is unavailable.
      return {
        attempted: true,
        persisted: false,
        reason: "set_item_failed"
      };
    }
  }

  #recoverFromCorruptPayload() {
    try {
      this.#storage.removeItem(this.#storageKey);
    } catch {
      // Ignore cleanup errors and continue with the in-memory fallback.
    }
    return new Map(this.#fallbackJobs);
  }

  #setPersistenceStatus(persistence) {
    this.#lastPersistenceStatus = createPersistenceStatus(persistence);
    try {
      this.#onPersistenceStatusChange(deepClone(this.#lastPersistenceStatus));
    } catch {
      // Keep repository operations resilient if UI callback handling fails.
    }
  }
}

function deepClone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function parsePersistedPayload(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }

  if (Array.isArray(parsed)) {
    return parseLegacyJobs(parsed);
  }

  if (!isPlainObject(parsed) || !hasExactKeys(parsed, ENVELOPE_KEYS)) {
    return { ok: false };
  }
  if (parsed.version !== STORAGE_SCHEMA_VERSION || !Array.isArray(parsed.jobs)) {
    return { ok: false };
  }

  return parseStoredJobs(parsed.jobs);
}

function parseStoredJobs(rawJobs) {
  const jobs = [];
  let invalidFound = false;
  let transcriptFound = false;

  for (const record of rawJobs) {
    const parsedRecord = fromStoredRecord(record);
    if (!parsedRecord) {
      invalidFound = true;
      continue;
    }
    jobs.push(parsedRecord.job);
    transcriptFound = transcriptFound || parsedRecord.hadTranscript;
  }

  return {
    ok: true,
    jobs,
    needsRewrite: invalidFound || transcriptFound
  };
}

function parseLegacyJobs(rawJobs) {
  const jobs = [];

  for (const record of rawJobs) {
    const normalized = fromLegacyRecord(record);
    if (!normalized) {
      continue;
    }
    jobs.push(normalized);
  }

  return {
    ok: true,
    jobs,
    needsRewrite: true
  };
}

function fromStoredRecord(record) {
  if (!isPlainObject(record) || !hasExactKeys(record, STORED_JOB_KEYS)) {
    return null;
  }

  const id = sanitizeStoredId(record.id);
  const customer = sanitizeStoredCustomer(record.customer);
  const tradeType = sanitizeStoredString(record.tradeType, TEXT_FIELD_LIMIT);
  const laborRate = sanitizeStoredNumber(record.laborRate);
  const rawTranscript = sanitizeStoredString(record.rawTranscript, LARGE_TEXT_FIELD_LIMIT);
  const status = sanitizeStoredStatus(record.status);
  const summary = sanitizeStoredString(record.summary, LARGE_TEXT_FIELD_LIMIT);
  const lineItems = sanitizeStoredLineItems(record.lineItems);
  const recommendedFollowUp = sanitizeStoredString(record.recommendedFollowUp, LARGE_TEXT_FIELD_LIMIT);
  const customerMessage = sanitizeStoredString(record.customerMessage, LARGE_TEXT_FIELD_LIMIT);
  const createdAt = sanitizeStoredString(record.createdAt, TEXT_FIELD_LIMIT);

  if (
    !id ||
    !customer ||
    tradeType === null ||
    laborRate === null ||
    rawTranscript === null ||
    !status ||
    summary === null ||
    !lineItems ||
    recommendedFollowUp === null ||
    customerMessage === null ||
    createdAt === null
  ) {
    return null;
  }

  return {
    hadTranscript: rawTranscript.length > 0,
    job: {
      id,
      customer: {
        name: customer.name,
        phone: "",
        address: ""
      },
      tradeType,
      laborRate,
      rawTranscript: "",
      photos: [],
      status,
      summary,
      lineItems,
      recommendedFollowUp,
      customerMessage,
      createdAt
    }
  };
}

function fromLegacyRecord(record) {
  if (!isPlainObject(record) || !hasExactKeys(record, LEGACY_JOB_KEYS)) {
    return null;
  }

  const normalized = normalizeRuntimeJob(record);
  return normalized ? redactForRuntimeRead(normalized) : null;
}

function normalizeRuntimeJob(record) {
  if (!isPlainObject(record)) {
    return null;
  }

  const id = sanitizeRuntimeId(record.id);
  const customer = sanitizeRuntimeCustomer(record.customer);
  const tradeType = sanitizeRuntimeString(record.tradeType, TEXT_FIELD_LIMIT);
  const laborRate = sanitizeRuntimeNumber(record.laborRate);
  const rawTranscript = sanitizeRuntimeString(record.rawTranscript, LARGE_TEXT_FIELD_LIMIT);
  const status = sanitizeRuntimeStatus(record.status);
  const summary = sanitizeRuntimeString(record.summary, LARGE_TEXT_FIELD_LIMIT);
  const lineItems = sanitizeRuntimeLineItems(record.lineItems);
  const recommendedFollowUp = sanitizeRuntimeString(record.recommendedFollowUp, LARGE_TEXT_FIELD_LIMIT);
  const customerMessage = sanitizeRuntimeString(record.customerMessage, LARGE_TEXT_FIELD_LIMIT);
  const createdAt = sanitizeRuntimeString(record.createdAt, TEXT_FIELD_LIMIT);
  const photos = sanitizeRuntimePhotos(record.photos);

  if (
    !id ||
    !customer ||
    tradeType === null ||
    laborRate === null ||
    rawTranscript === null ||
    !status ||
    summary === null ||
    !lineItems ||
    recommendedFollowUp === null ||
    customerMessage === null ||
    createdAt === null ||
    !photos
  ) {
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
    createdAt
  };
}

function redactForRuntimeRead(job) {
  return {
    ...job,
    customer: {
      name: job.customer.name,
      phone: "",
      address: "",
      email: ""
    },
    rawTranscript: "",
    photos: []
  };
}

function toPersistedRecord(job) {
  const normalized = normalizeRuntimeJob(job);
  if (!normalized) {
    return null;
  }

  return {
    id: normalized.id,
    customer: { name: normalized.customer.name },
    tradeType: normalized.tradeType,
    laborRate: normalized.laborRate,
    rawTranscript: "",
    status: normalized.status,
    summary: normalized.summary,
    lineItems: normalized.lineItems.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      total: item.total
    })),
    recommendedFollowUp: normalized.recommendedFollowUp,
    customerMessage: normalized.customerMessage,
    createdAt: normalized.createdAt
  };
}

function withPersistenceResult(job, persistence) {
  return {
    ...job,
    persistence: createPersistenceStatus(persistence)
  };
}

function createPersistenceStatus(persistence) {
  const attempted = Boolean(persistence?.attempted);
  const persisted = Boolean(persistence?.persisted);
  const reason = sanitizeRuntimeString(persistence?.reason ?? "", TEXT_FIELD_LIMIT) || "";
  return {
    attempted,
    persisted,
    degraded: !persisted,
    reason,
    updatedAt: new Date().toISOString()
  };
}

function sanitizeStoredCustomer(value) {
  if (!isPlainObject(value) || !hasExactKeys(value, STORED_CUSTOMER_KEYS)) {
    return null;
  }

  const name = sanitizeStoredString(value.name, TEXT_FIELD_LIMIT);
  if (name === null) {
    return null;
  }

  return { name };
}

function sanitizeRuntimeCustomer(value) {
  if (!isPlainObject(value) || !hasRuntimeCustomerKeys(value)) {
    return null;
  }

  const name = sanitizeRuntimeString(value.name, TEXT_FIELD_LIMIT);
  const phone = sanitizeRuntimeString(value.phone, TEXT_FIELD_LIMIT);
  const address = sanitizeRuntimeString(value.address, LARGE_TEXT_FIELD_LIMIT);
  const email = "email" in value ? sanitizeRuntimeString(value.email, TEXT_FIELD_LIMIT) : "";
  if (name === null || phone === null || address === null || email === null) {
    return null;
  }

  return { name, phone, address, email };
}

function sanitizeStoredLineItems(value) {
  if (!Array.isArray(value)) {
    return null;
  }

  const lineItems = [];
  for (const item of value) {
    if (!isPlainObject(item) || !hasExactKeys(item, STORED_LINE_ITEM_KEYS)) {
      return null;
    }

    const description = sanitizeStoredString(item.description, TEXT_FIELD_LIMIT);
    const quantity = sanitizeStoredNumber(item.quantity);
    const unitPrice = sanitizeStoredNumber(item.unitPrice);
    if (description === null || quantity === null || unitPrice === null || quantity < 0 || unitPrice < 0) {
      return null;
    }

    lineItems.push({
      description,
      quantity,
      unitPrice,
      total: roundMoney(quantity * unitPrice)
    });
  }

  return lineItems;
}

function sanitizeRuntimeLineItems(value) {
  if (!Array.isArray(value)) {
    return null;
  }

  const lineItems = [];
  for (const item of value) {
    if (!isPlainObject(item) || !hasExactKeys(item, STORED_LINE_ITEM_KEYS)) {
      return null;
    }

    const description = sanitizeRuntimeString(item.description, TEXT_FIELD_LIMIT);
    const quantity = sanitizeRuntimeNumber(item.quantity);
    const unitPrice = sanitizeRuntimeNumber(item.unitPrice);
    if (description === null || quantity === null || unitPrice === null || quantity < 0 || unitPrice < 0) {
      return null;
    }

    lineItems.push({
      description,
      quantity,
      unitPrice,
      total: roundMoney(quantity * unitPrice)
    });
  }

  return lineItems;
}

function sanitizeRuntimePhotos(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const photos = [];
  for (const photo of value) {
    if (!isPlainObject(photo)) {
      continue;
    }

    const name = sanitizeRuntimeString(photo.name, TEXT_FIELD_LIMIT);
    const url = sanitizeRuntimeString(photo.url, LARGE_TEXT_FIELD_LIMIT);
    if (name === null || url === null) {
      continue;
    }

    photos.push({ name, url });
  }

  return photos;
}

function sanitizeStoredId(value) {
  const id = sanitizeStoredString(value, TEXT_FIELD_LIMIT);
  if (id === null || id.length === 0) {
    return null;
  }
  return id;
}

function sanitizeRuntimeId(value) {
  const id = sanitizeRuntimeString(value, TEXT_FIELD_LIMIT);
  if (id === null || id.length === 0) {
    return null;
  }
  return id;
}

function sanitizeStoredStatus(value) {
  if (typeof value !== "string" || !ALLOWED_STATUSES.has(value)) {
    return null;
  }
  return value;
}

function sanitizeRuntimeStatus(value) {
  if (typeof value !== "string" || !ALLOWED_STATUSES.has(value)) {
    return null;
  }
  return value;
}

function sanitizeStoredString(value, maxLength) {
  if (typeof value !== "string") {
    return null;
  }
  return value.slice(0, maxLength);
}

function sanitizeRuntimeString(value, maxLength) {
  if (typeof value === "string") {
    return value.slice(0, maxLength);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return null;
}

function sanitizeStoredNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return roundMoney(value);
}

function sanitizeRuntimeNumber(value) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }
  return roundMoney(number);
}

function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object") {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasRuntimeCustomerKeys(value) {
  const requiredKeys = ["name", "phone", "address"];
  const allowedKeys = new Set([...requiredKeys, "email"]);
  const keys = Object.keys(value);
  return requiredKeys.every((key) => keys.includes(key))
    && keys.every((key) => allowedKeys.has(key));
}

function hasExactKeys(value, expectedKeys) {
  const keys = Object.keys(value);
  if (keys.length !== expectedKeys.length) {
    return false;
  }
  return keys.every((key) => expectedKeys.includes(key));
}
