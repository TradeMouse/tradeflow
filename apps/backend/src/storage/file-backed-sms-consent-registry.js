import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const DEFAULT_PERSISTENCE = Object.freeze({
  attempted: false,
  persisted: true,
  reason: "initial_state"
});

// Matches the default SMS-consent token TTL used when issuing a consent link, so an
// approval that never received an explicit expiresAt still ages out instead of
// staying valid forever (see server.js's smsConsentTokenTtlMs default).
const DEFAULT_APPROVAL_TTL_MS = 604_800_000;

export class FileBackedSmsConsentRegistry {
  #filePath;
  #writeQueue = Promise.resolve();
  #records = new Map();
  #loaded = false;
  #loadPromise = null;
  #lastPersistence = createPersistenceStatus(DEFAULT_PERSISTENCE);

  constructor({ filePath } = {}) {
    this.#filePath = filePath;
  }

  async listByOrg(orgId) {
    await this.#ensureLoaded();

    const approvals = [];
    for (const record of this.#records.values()) {
      if (record.orgId !== orgId || record.status !== "approved") {
        continue;
      }
      approvals.push(clone(record));
    }

    approvals.sort((left, right) => {
      const leftTime = Date.parse(left.approvedAt || left.updatedAt || "");
      const rightTime = Date.parse(right.approvedAt || right.updatedAt || "");
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) {
        return rightTime - leftTime;
      }
      return 0;
    });

    return {
      approvals,
      persistence: clone(this.#lastPersistence)
    };
  }

  async findByTokenHash(tokenHash) {
    await this.#ensureLoaded();

    const record = this.#records.get(buildRecordKey(tokenHash));
    return {
      approval: record ? clone(record) : null,
      persistence: clone(this.#lastPersistence)
    };
  }

  async upsertIssue(orgId, rawRecord) {
    await this.#ensureLoaded();

    const normalizedRecord = normalizeIssueRecord(orgId, rawRecord);
    if (!normalizedRecord) {
      return {
        ok: false,
        status: 422,
        error: "Invalid sms consent issue",
        persistence: clone(this.#lastPersistence)
      };
    }

    this.#records.set(buildRecordKey(normalizedRecord.tokenHash), normalizedRecord);
    const persistence = await this.#persist(this.#records);

    return {
      ok: true,
      status: 200,
      issue: clone(normalizedRecord),
      persistence
    };
  }

  async upsertApproval(orgId, rawRecord) {
    await this.#ensureLoaded();

    const normalizedRecord = normalizeApprovalRecord(orgId, rawRecord);
    if (!normalizedRecord) {
      return {
        ok: false,
        status: 422,
        error: "Invalid sms consent approval",
        persistence: clone(this.#lastPersistence)
      };
    }

    this.#records.set(buildRecordKey(normalizedRecord.tokenHash), normalizedRecord);
    const persistence = await this.#persist(this.#records);

    return {
      ok: true,
      status: 200,
      approval: clone(normalizedRecord),
      persistence
    };
  }

  async deleteByOrg(orgId) {
    await this.#ensureLoaded();

    const normalizedOrgId = sanitizeString(orgId, 128) || "";
    if (!normalizedOrgId) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: clone(this.#lastPersistence)
      };
    }

    let deletedCount = 0;
    const candidateRecords = new Map();
    for (const [key, record] of this.#records.entries()) {
      if (record.orgId === normalizedOrgId) {
        deletedCount += 1;
        continue;
      }

      candidateRecords.set(key, record);
    }

    if (deletedCount === 0) {
      return {
        ok: true,
        status: 200,
        deletedCount: 0,
        persistence: clone(this.#lastPersistence)
      };
    }

    this.#records = candidateRecords;
    const persistence = await this.#persist(this.#records);
    return {
      ok: true,
      status: 200,
      deletedCount,
      persistence
    };
  }

  getPersistenceSnapshot() {
    return clone(this.#lastPersistence);
  }

  async getReadinessStatus() {
    await this.#ensureLoaded();
    return {
      persistence: clone(this.#lastPersistence)
    };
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
        const recovered = await quarantineCorruptStoreFile(this.#filePath);
        this.#records = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: recovered,
          reason: recovered ? "corrupt_store_recovered" : "corrupt_store_unrecoverable"
        });
        return;
      }

      const records = new Map();
      const entries = Array.isArray(parsed.consents) ? parsed.consents : [];
      for (const entry of entries) {
        const normalized = normalizePersistedRecord(entry);
        if (!normalized) {
          continue;
        }

        records.set(buildRecordKey(normalized.tokenHash), normalized);
      }

      this.#records = records;
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        this.#records = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "new_store"
        });
        return;
      }

      this.#records = new Map();
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: false,
        reason: "snapshot_file_read_failed",
        detail: formatFilesystemErrorDetail(error)
      });
    } finally {
      this.#loaded = true;
      this.#loadPromise = null;
    }
  }

  async #persist(sourceRecords) {
    const payload = {
      version: 1,
      consents: Array.from(sourceRecords.values(), (record) => clone(record))
    };

    this.#writeQueue = this.#writeQueue.then(async () => {
      const snapshotWritten = await writeAtomicFile(this.#filePath, JSON.stringify(payload, null, 2));
      if (!snapshotWritten) {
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

function normalizeApprovalRecord(orgId, rawRecord) {
  const normalizedOrgId = sanitizeString(orgId, 128) || "";
  const tokenHash = sanitizeString(rawRecord?.tokenHash, 128);
  const requestedPhone = normalizePhoneNumber(
    sanitizeString(rawRecord?.requestedPhone, 128)
    || sanitizeString(rawRecord?.mobile, 128)
    || sanitizeString(rawRecord?.phone, 128)
  );

  if (!normalizedOrgId || !tokenHash || !requestedPhone) {
    return null;
  }

  const approvedAt = sanitizeString(rawRecord?.approvedAt, 64) || new Date().toISOString();
  const updatedAt = sanitizeString(rawRecord?.updatedAt, 64) || approvedAt;
  const explicitExpiresAt = sanitizeString(rawRecord?.expiresAt, 64) || "";
  const defaultExpiresAt = Number.isFinite(Date.parse(approvedAt))
    ? new Date(Date.parse(approvedAt) + DEFAULT_APPROVAL_TTL_MS).toISOString()
    : new Date(Date.now() + DEFAULT_APPROVAL_TTL_MS).toISOString();

  return {
    tokenHash,
    orgId: normalizedOrgId,
    status: "approved",
    issuedAt: sanitizeString(rawRecord?.issuedAt, 64) || approvedAt,
    requestedAt: sanitizeString(rawRecord?.requestedAt, 64) || sanitizeString(rawRecord?.issuedAt, 64) || approvedAt,
    expiresAt: explicitExpiresAt || defaultExpiresAt,
    approvedAt,
    approvedByName: sanitizeString(rawRecord?.approvedByName, 128) || "Customer",
    approvalNote: sanitizeString(rawRecord?.approvalNote, 2_000) || sanitizeString(rawRecord?.note, 2_000) || "",
    note: sanitizeString(rawRecord?.note, 2_000) || sanitizeString(rawRecord?.approvalNote, 2_000) || "",
    reference: sanitizeString(rawRecord?.reference, 80) || "",
    source: sanitizeString(rawRecord?.source, 64) || "public_page",
    deliveryChannel: sanitizeString(rawRecord?.deliveryChannel, 64) || "sms",
    requestedPhone,
    updatedAt
  };
}

function normalizePersistedRecord(entry) {
  if (!entry || typeof entry !== "object") {
    return null;
  }

  const tokenHash = sanitizeString(entry.tokenHash, 128);
  const orgId = sanitizeString(entry.orgId, 128) || "";
  if (!tokenHash || !orgId) {
    return null;
  }

  const status = sanitizeString(entry.status, 64) || "requested";
  if (status === "approved") {
    return normalizeApprovalRecord(orgId, entry);
  }

  return normalizeIssueRecord(orgId, entry);
}

function normalizeIssueRecord(orgId, rawRecord) {
  const normalizedOrgId = sanitizeString(orgId, 128) || "";
  const tokenHash = sanitizeString(rawRecord?.tokenHash, 128);
  const issuedAt = sanitizeString(rawRecord?.issuedAt, 64) || new Date().toISOString();
  const expiresAt = sanitizeString(rawRecord?.expiresAt, 64) || "";

  if (!normalizedOrgId || !tokenHash || !expiresAt) {
    return null;
  }

  return {
    tokenHash,
    orgId: normalizedOrgId,
    status: "requested",
    issuedAt,
    requestedAt: sanitizeString(rawRecord?.requestedAt, 64) || issuedAt,
    expiresAt,
    approvedAt: sanitizeString(rawRecord?.approvedAt, 64) || "",
    approvedByName: sanitizeString(rawRecord?.approvedByName, 128) || "",
    approvalNote: sanitizeString(rawRecord?.approvalNote, 2_000) || "",
    note: sanitizeString(rawRecord?.note, 2_000) || "",
    reference: sanitizeString(rawRecord?.reference, 80) || "",
    source: sanitizeString(rawRecord?.source, 64) || "public_page",
    deliveryChannel: sanitizeString(rawRecord?.deliveryChannel, 64) || "sms",
    requestedPhone: sanitizeString(rawRecord?.requestedPhone, 128) || "",
    updatedAt: sanitizeString(rawRecord?.updatedAt, 64) || issuedAt
  };
}

function buildRecordKey(tokenHash) {
  return sanitizeString(tokenHash, 128) || "";
}

function normalizePhoneNumber(value) {
  const digits = sanitizeString(value, 128)?.replace(/\D+/g, "") || "";
  if (digits.length === 11 && digits.startsWith("1")) {
    return digits.slice(1);
  }

  return digits;
}

async function writeAtomicFile(filePath, body) {
  const temporaryPath = buildTemporaryStorePath(filePath);
  try {
    await mkdir(dirname(filePath), { recursive: true });
    // This file carries the same category of PII (phone numbers, approver
    // names) as the jobs snapshot, so it must not be left world-readable --
    // preserve an existing restrictive mode, or default to 0600 for a new file.
    const targetFileMode = await readStoreFileMode(filePath);
    await writeFile(temporaryPath, body, { encoding: "utf8", mode: targetFileMode });
    await rename(temporaryPath, filePath);
    return true;
  } catch {
    try {
      await unlink(temporaryPath);
    } catch {
      // Ignore cleanup failure; original write error already handled.
    }
    return false;
  }
}

async function readStoreFileMode(filePath) {
  try {
    const existing = await stat(filePath);
    return existing.mode & 0o777;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return 0o600;
    }
    throw error;
  }
}

function createPersistenceStatus({ attempted, persisted, reason, detail }) {
  const status = {
    attempted: Boolean(attempted),
    persisted: Boolean(persisted),
    degraded: !persisted,
    reason: sanitizeString(reason, 128) || "unknown",
    updatedAt: new Date().toISOString()
  };

  const sanitizedDetail = sanitizeString(detail, 128);
  if (sanitizedDetail) {
    status.detail = sanitizedDetail;
  }

  return status;
}

function tryParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStoreSnapshot(value) {
  return Boolean(value && typeof value === "object" && Array.isArray(value.consents));
}

function buildTemporaryStorePath(filePath) {
  return `${filePath}.tmp-${process.pid}-${Date.now()}`;
}

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.slice(0, maxLength);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }

  return null;
}

async function quarantineCorruptStoreFile(filePath) {
  const backupPath = `${filePath}.corrupt-${Date.now()}`;

  try {
    await rename(filePath, backupPath);
    return true;
  } catch {
    return false;
  }
}

function formatFilesystemErrorDetail(error) {
  if (!error || typeof error !== "object") {
    return "";
  }

  const code = sanitizeString(error.code, 48);
  const syscall = sanitizeString(error.syscall, 48);
  return [code, syscall].filter(Boolean).join(":").slice(0, 128);
}

function clone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value));
}
