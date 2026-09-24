import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { decryptSensitiveFieldValue, encryptSensitiveFieldValue } from "../crypto/sensitive-field-codec.js";

const DEFAULT_PERSISTENCE = Object.freeze({
  attempted: false,
  persisted: true,
  reason: "initial_state"
});

// This registry carries the same category of PII as the job store's
// `customer.phone`/`customer.address` fields (Backend H9), so it uses the
// exact same AES-256-GCM field-level encryption-at-rest codec
// (`../crypto/sensitive-field-codec.js`), keyed by the same
// `TRADEFLOW_BACKEND_ENCRYPTION_KEY`/`_KEY_RING` env vars as the job store.
// `tokenHash` and `orgId` stay in plaintext: they're not PII (the token
// itself is never stored, only its hash) and are needed unencrypted for
// indexing and to build the AAD binding below.
const CONSENT_SENSITIVE_FIELDS = Object.freeze(["requestedPhone", "approvedByName", "note", "approvalNote"]);

// Matches the default SMS-consent token TTL used when issuing a consent link, so an
// approval that never received an explicit expiresAt still ages out instead of
// staying valid forever (see server.js's smsConsentTokenTtlMs default).
const DEFAULT_APPROVAL_TTL_MS = 604_800_000;

export class FileBackedSmsConsentRegistry {
  #filePath;
  #encryptionKey;
  #decryptionKeys;
  #writeQueue = Promise.resolve();
  #records = new Map();
  #loaded = false;
  #loadPromise = null;
  #lastPersistence = createPersistenceStatus(DEFAULT_PERSISTENCE);

  constructor({ filePath, encryptionKey, decryptionKeys } = {}) {
    this.#filePath = filePath;
    this.#encryptionKey = encryptionKey || null;
    this.#decryptionKeys = Array.isArray(decryptionKeys) ? decryptionKeys : [];
  }

  async listByOrg(orgId) {
    await this.#ensureLoaded();

    const approvals = [];
    for (const entry of this.#records.values()) {
      if (entry.data.orgId !== orgId || entry.data.status !== "approved") {
        continue;
      }
      approvals.push(clone(entry.data));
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

    const entry = this.#records.get(buildRecordKey(tokenHash));
    return {
      approval: entry ? clone(entry.data) : null,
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

    this.#records.set(buildRecordKey(normalizedRecord.tokenHash), { data: normalizedRecord, encryptedFallback: null });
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

    this.#records.set(buildRecordKey(normalizedRecord.tokenHash), { data: normalizedRecord, encryptedFallback: null });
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
    for (const [key, entry] of this.#records.entries()) {
      if (entry.data.orgId === normalizedOrgId) {
        deletedCount += 1;
        continue;
      }

      candidateRecords.set(key, entry);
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
      let needsEncryptionRewrite = false;
      const entries = Array.isArray(parsed.consents) ? parsed.consents : [];
      for (const rawEntry of entries) {
        if (!rawEntry || typeof rawEntry !== "object") {
          continue;
        }

        const orgId = sanitizeString(rawEntry.orgId, 128) || "";
        const tokenHash = sanitizeString(rawEntry.tokenHash, 128) || "";
        const decrypted = decryptConsentRecordFields(rawEntry, {
          orgId,
          tokenHash,
          encryptionKey: this.#encryptionKey,
          decryptionKeys: this.#decryptionKeys
        });

        const normalized = normalizePersistedRecord(decrypted.entry);
        if (!normalized) {
          continue;
        }
        if (decrypted.needsEncryptionRewrite) {
          needsEncryptionRewrite = true;
        }

        records.set(buildRecordKey(normalized.tokenHash), {
          data: normalized,
          encryptedFallback: decrypted.encryptedFallback
        });
      }

      this.#records = records;
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });

      if (needsEncryptionRewrite) {
        await this.#persist(this.#records);
      }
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
      consents: Array.from(sourceRecords.values(), (entry) =>
        serializeConsentRecordForPersistence(entry, this.#encryptionKey)
      )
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

function decryptConsentRecordFields(rawEntry, { orgId, tokenHash, encryptionKey, decryptionKeys }) {
  const decryptedEntry = { ...rawEntry };
  const encryptedFallback = {};
  let needsEncryptionRewrite = false;

  for (const fieldPath of CONSENT_SENSITIVE_FIELDS) {
    const currentValue = rawEntry[fieldPath];
    if (typeof currentValue !== "string") {
      continue;
    }

    const decrypted = decryptSensitiveFieldValue(currentValue, {
      encryptionKey,
      decryptionKeys,
      aad: buildConsentFieldAad({ orgId, tokenHash, fieldPath })
    });
    decryptedEntry[fieldPath] = decrypted.value;

    if (decrypted.encryptedSourceValue) {
      encryptedFallback[fieldPath] = decrypted.encryptedSourceValue;
    }
    if (decrypted.needsEncryptionRewrite) {
      needsEncryptionRewrite = true;
    }
  }

  return {
    entry: decryptedEntry,
    encryptedFallback: Object.keys(encryptedFallback).length > 0 ? encryptedFallback : null,
    needsEncryptionRewrite
  };
}

function serializeConsentRecordForPersistence(recordEntry, encryptionKey) {
  const data = recordEntry?.data && typeof recordEntry.data === "object" ? { ...recordEntry.data } : {};
  const encryptedFallback = recordEntry?.encryptedFallback && typeof recordEntry.encryptedFallback === "object"
    ? recordEntry.encryptedFallback
    : null;
  const orgId = sanitizeString(data.orgId, 128) || "";
  const tokenHash = sanitizeString(data.tokenHash, 128) || "";

  for (const fieldPath of CONSENT_SENSITIVE_FIELDS) {
    // A preserved fallback means the last load couldn't decrypt this field
    // (missing/wrong key), so the normalized value may just be a validation
    // default (e.g. approvedByName's "Customer" fallback) rather than real
    // data. Always write the original ciphertext back untouched in that
    // case -- checking this before looking at the current value avoids
    // quietly replacing undecryptable ciphertext with a placeholder default.
    if (encryptedFallback && typeof encryptedFallback[fieldPath] === "string") {
      data[fieldPath] = encryptedFallback[fieldPath];
      continue;
    }

    const currentValue = data[fieldPath];
    if (typeof currentValue !== "string") {
      continue;
    }

    data[fieldPath] = encryptSensitiveFieldValue(currentValue, encryptionKey, {
      aad: buildConsentFieldAad({ orgId, tokenHash, fieldPath })
    });
  }

  return data;
}

function buildConsentFieldAad({ orgId, tokenHash, fieldPath }) {
  const normalizedOrgId = sanitizeString(orgId, 128) || "";
  const normalizedTokenHash = sanitizeString(tokenHash, 128) || "";
  const normalizedFieldPath = sanitizeString(fieldPath, 128) || "";
  return Buffer.from(`${normalizedOrgId}\u0000${normalizedTokenHash}\u0000${normalizedFieldPath}`, "utf8");
}

function normalizeApprovalRecord(orgId, rawRecord, { requireRequestedPhone = true } = {}) {
  const normalizedOrgId = sanitizeString(orgId, 128) || "";
  const tokenHash = sanitizeString(rawRecord?.tokenHash, 128);
  const requestedPhone = normalizePhoneNumber(
    sanitizeString(rawRecord?.requestedPhone, 128)
    || sanitizeString(rawRecord?.mobile, 128)
    || sanitizeString(rawRecord?.phone, 128)
  );

  if (!normalizedOrgId || !tokenHash || (requireRequestedPhone && !requestedPhone)) {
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
    // A previously-valid approval loaded from disk must not disappear just
    // because its phone number is currently undecryptable (wrong/missing
    // key): the ciphertext is preserved via `encryptedFallback` and the
    // record keeps its status/expiry, matching the job store's
    // redact-but-preserve behavior at the record level, not only per-field.
    return normalizeApprovalRecord(orgId, entry, { requireRequestedPhone: false });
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
