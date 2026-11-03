import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { sanitizeString } from "../sanitize-string.js";
import { resolvePlanCatalogEntry } from "../billing/plans.js";

const DEFAULT_PERSISTENCE = Object.freeze({
  attempted: false,
  persisted: true,
  reason: "initial_state"
});

/**
 * File-backed org billing records. Keyed by orgId.
 * Access-code hashes for self-serve signup live on the same record so sign-in
 * can resolve a principal without expanding TRADEFLOW_AUTH_TOKENS.
 */
export class FileBackedBillingStore {
  #filePath;
  #writeQueue = Promise.resolve();
  #records = new Map();
  #accessCodeIndex = new Map();
  /** @type {Map<string, { orgId: string, userId: string }>} hash → principal for sync auth */
  #accessCodePrincipals = new Map();
  #loaded = false;
  #loadPromise = null;
  #lastPersistence = createPersistenceStatus(DEFAULT_PERSISTENCE);
  #now;

  constructor({ filePath, now = () => new Date() } = {}) {
    this.#filePath = filePath;
    this.#now = now;
  }

  async getByOrgId(orgId) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    const entry = this.#records.get(key);
    return {
      billing: entry ? clone(entry) : null,
      persistence: clone(this.#lastPersistence)
    };
  }

  /**
   * Returns existing record or creates a comped Pilot (free) default.
   * Existing orgs without a row stay entitled until they card Starter.
   */
  async getOrCreate(orgId, { defaults } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: clone(this.#lastPersistence)
      };
    }

    const existing = this.#records.get(key);
    if (existing) {
      return {
        ok: true,
        status: 200,
        created: false,
        billing: clone(existing),
        persistence: clone(this.#lastPersistence)
      };
    }

    const created = normalizeBillingRecord(key, {
      billingStatus: "free",
      planId: "free",
      ...defaults
    }, { now: this.#now });

    this.#records.set(key, created);
    this.#reindexAccessCodes();
    const persistence = await this.#persist();

    return {
      ok: true,
      status: 200,
      created: true,
      billing: clone(created),
      persistence
    };
  }

  async upsert(orgId, patch = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: clone(this.#lastPersistence)
      };
    }

    const current = this.#records.get(key) || null;
    const next = normalizeBillingRecord(key, {
      ...(current || {}),
      ...patch,
      orgId: key
    }, { now: this.#now });

    if (!next) {
      return {
        ok: false,
        status: 422,
        error: "Invalid billing record",
        persistence: clone(this.#lastPersistence)
      };
    }

    this.#records.set(key, next);
    this.#reindexAccessCodes();
    const persistence = await this.#persist();

    return {
      ok: true,
      status: 200,
      billing: clone(next),
      persistence
    };
  }

  async findByStripeCustomerId(customerId) {
    await this.#ensureLoaded();
    const needle = sanitizeString(customerId, 256) || "";
    if (!needle) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    for (const record of this.#records.values()) {
      if (record.stripeCustomerId === needle) {
        return { billing: clone(record), persistence: clone(this.#lastPersistence) };
      }
    }

    return { billing: null, persistence: clone(this.#lastPersistence) };
  }

  async findByStripeSubscriptionId(subscriptionId) {
    await this.#ensureLoaded();
    const needle = sanitizeString(subscriptionId, 256) || "";
    if (!needle) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    for (const record of this.#records.values()) {
      if (record.stripeSubscriptionId === needle) {
        return { billing: clone(record), persistence: clone(this.#lastPersistence) };
      }
    }

    return { billing: null, persistence: clone(this.#lastPersistence) };
  }

  async findPrincipalByAccessCode(accessCode) {
    await this.#ensureLoaded();
    return this.resolveAccessCodePrincipalSync(accessCode);
  }

  /**
   * Sync principal lookup for Bearer auth after the store has been loaded.
   * Returns null until the first ensureLoaded/getOrCreate has run.
   */
  resolveAccessCodePrincipalSync(accessCode) {
    const code = sanitizeString(accessCode, 256) || "";
    if (!code) {
      return null;
    }

    const hash = hashAccessCode(code);
    const cached = this.#accessCodePrincipals.get(hash);
    if (cached) {
      return { ...cached };
    }

    const orgId = this.#accessCodeIndex.get(hash);
    if (!orgId) {
      return null;
    }

    const record = this.#records.get(orgId);
    if (!record) {
      return null;
    }

    return {
      orgId: record.orgId,
      userId: record.signupUserId || "user-owner"
    };
  }

  async issueSignupAccessCode(orgId, { userId = "user-owner" } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const accessCode = `tf_${randomBytes(18).toString("base64url")}`;
    const result = await this.upsert(key, {
      accessCodeHash: hashAccessCode(accessCode),
      signupUserId: sanitizeString(userId, 128) || "user-owner"
    });

    if (!result.ok) {
      return result;
    }

    return {
      ok: true,
      status: 200,
      accessCode,
      billing: result.billing,
      persistence: result.persistence
    };
  }

  async incrementSmsUsage(orgId, { count = 1 } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const current = ensured.billing;
    const nextUsed = Math.max(0, Number(current.smsUsedPeriod) || 0) + Math.max(1, Number(count) || 1);
    return this.upsert(key, {
      smsUsedPeriod: nextUsed,
      smsUsageUpdatedAt: toIso(this.#now())
    });
  }

  async resetSmsPeriod(orgId, { periodStart, periodEnd, smsIncludedMonthly } = {}) {
    const key = sanitizeString(orgId, 128) || "";
    return this.upsert(key, {
      smsUsedPeriod: 0,
      periodStart: sanitizeString(periodStart, 64) || toIso(this.#now()),
      periodEnd: sanitizeString(periodEnd, 64) || "",
      ...(Number.isFinite(Number(smsIncludedMonthly))
        ? { smsIncludedMonthly: Number(smsIncludedMonthly) }
        : {}),
      smsUsageUpdatedAt: toIso(this.#now())
    });
  }

  async hasProcessedWebhookEvent(eventId) {
    await this.#ensureLoaded();
    const id = sanitizeString(eventId, 256) || "";
    if (!id) {
      return false;
    }
    for (const record of this.#records.values()) {
      if (Array.isArray(record.processedWebhookEventIds) && record.processedWebhookEventIds.includes(id)) {
        return true;
      }
    }
    return false;
  }

  async markWebhookEventProcessed(orgId, eventId) {
    const key = sanitizeString(orgId, 128) || "";
    const id = sanitizeString(eventId, 256) || "";
    if (!key || !id) {
      return { ok: false, status: 422, error: "orgId and eventId are required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const existing = Array.isArray(ensured.billing.processedWebhookEventIds)
      ? ensured.billing.processedWebhookEventIds
      : [];
    if (existing.includes(id)) {
      return { ok: true, status: 200, billing: ensured.billing, duplicate: true };
    }

    const nextIds = [...existing, id].slice(-100);
    return this.upsert(key, { processedWebhookEventIds: nextIds });
  }

  getPersistenceSnapshot() {
    return clone(this.#lastPersistence);
  }

  /** Ensure the on-disk snapshot is loaded (for sync access-code auth). */
  async warm() {
    await this.#ensureLoaded();
    return clone(this.#lastPersistence);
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
        await quarantineCorruptStoreFile(this.#filePath);
        this.#records = new Map();
        this.#accessCodeIndex = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "corrupt_store_recovered"
        });
        return;
      }

      const records = new Map();
      const entries = Array.isArray(parsed.orgs) ? parsed.orgs : [];
      for (const rawEntry of entries) {
        const normalized = normalizeBillingRecord(rawEntry?.orgId, rawEntry, { now: this.#now });
        if (!normalized) {
          continue;
        }
        records.set(normalized.orgId, normalized);
      }

      this.#records = records;
      this.#reindexAccessCodes();
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        this.#records = new Map();
        this.#accessCodeIndex = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "new_store"
        });
        return;
      }

      this.#records = new Map();
      this.#accessCodeIndex = new Map();
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: false,
        reason: "snapshot_file_read_failed",
        detail: String(error?.message || error || "read_failed").slice(0, 256)
      });
    } finally {
      this.#loaded = true;
      this.#loadPromise = null;
    }
  }

  #reindexAccessCodes() {
    const index = new Map();
    const principals = new Map();
    for (const record of this.#records.values()) {
      if (record.accessCodeHash) {
        index.set(record.accessCodeHash, record.orgId);
        principals.set(record.accessCodeHash, {
          orgId: record.orgId,
          userId: record.signupUserId || "user-owner"
        });
      }
    }
    this.#accessCodeIndex = index;
    this.#accessCodePrincipals = principals;
  }

  async #persist() {
    const payload = {
      version: 1,
      orgs: Array.from(this.#records.values())
    };

    this.#writeQueue = this.#writeQueue.then(async () => {
      const written = await writeAtomicFile(this.#filePath, JSON.stringify(payload, null, 2));
      if (!written) {
        return createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed"
        });
      }
      return createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return clone(status);
  }
}

export function normalizeBillingRecord(orgId, raw = {}, { now = () => new Date() } = {}) {
  const key = sanitizeString(orgId, 128) || sanitizeString(raw?.orgId, 128) || "";
  if (!key) {
    return null;
  }

  const plan = resolvePlanCatalogEntry(raw?.planId);
  const billingStatus = sanitizeString(raw?.billingStatus, 32)?.toLowerCase() || "free";
  const timestamp = toIso(now());

  return {
    orgId: key,
    billingStatus: billingStatus || "free",
    planId: plan.planId,
    stripeCustomerId: sanitizeString(raw?.stripeCustomerId, 256) || "",
    stripeSubscriptionId: sanitizeString(raw?.stripeSubscriptionId, 256) || "",
    stripeSmsSubscriptionItemId: sanitizeString(raw?.stripeSmsSubscriptionItemId, 256) || "",
    seatLimit: Number.isFinite(Number(raw?.seatLimit)) ? Number(raw.seatLimit) : plan.seatLimit,
    smsIncludedMonthly: Number.isFinite(Number(raw?.smsIncludedMonthly))
      ? Number(raw.smsIncludedMonthly)
      : plan.smsIncludedMonthly,
    smsUsedPeriod: Math.max(0, Number(raw?.smsUsedPeriod) || 0),
    periodStart: sanitizeString(raw?.periodStart, 64) || "",
    periodEnd: sanitizeString(raw?.periodEnd, 64) || "",
    pastDueSince: sanitizeString(raw?.pastDueSince, 64) || "",
    billingEmail: sanitizeString(raw?.billingEmail, 320) || "",
    orgDisplayName: sanitizeString(raw?.orgDisplayName, 256) || "",
    accessCodeHash: sanitizeString(raw?.accessCodeHash, 128) || "",
    signupUserId: sanitizeString(raw?.signupUserId, 128) || "",
    processedWebhookEventIds: Array.isArray(raw?.processedWebhookEventIds)
      ? raw.processedWebhookEventIds.map((id) => sanitizeString(id, 256)).filter(Boolean).slice(-100)
      : [],
    smsUsageUpdatedAt: sanitizeString(raw?.smsUsageUpdatedAt, 64) || "",
    createdAt: sanitizeString(raw?.createdAt, 64) || timestamp,
    updatedAt: timestamp
  };
}

export function hashAccessCode(accessCode) {
  return createHash("sha256")
    .update(`tradeflow-access|${sanitizeString(accessCode, 256) || ""}`, "utf8")
    .digest("hex");
}

function createPersistenceStatus({ attempted, persisted, reason, detail }) {
  const status = {
    attempted: Boolean(attempted),
    persisted: Boolean(persisted),
    reason: sanitizeString(reason, 128) || "unknown"
  };
  if (detail) {
    status.detail = sanitizeString(detail, 256);
  }
  return Object.freeze(status);
}

function tryParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStoreSnapshot(value) {
  return Boolean(value && typeof value === "object" && Number(value.version) === 1 && Array.isArray(value.orgs));
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}

async function writeAtomicFile(filePath, contents) {
  const directory = dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(tempPath, contents, "utf8");
    await rename(tempPath, filePath);
    return true;
  } catch {
    try {
      await unlink(tempPath);
    } catch {
      // ignore cleanup failures
    }
    return false;
  }
}

async function quarantineCorruptStoreFile(filePath) {
  const quarantinePath = `${filePath}.corrupt.${Date.now()}`;
  try {
    await rename(filePath, quarantinePath);
    return true;
  } catch {
    return false;
  }
}
