import { appendFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const DEFAULT_COMPACTION_MAX_OPS = 500;
const DEFAULT_COMPACTION_MAX_BYTES = 5_242_880;

export class JournalBackedJobStore {
  #filePath;
  #walFilePath;
  #strictPersistenceMode;
  #compactionMaxOps;
  #compactionMaxBytes;
  #helpers;
  #strictWriteQueue = Promise.resolve();
  #records = new Map();
  #loaded = false;
  #loadPromise = null;
  #writeQueue = Promise.resolve();
  #lastPersistence;
  #lastAtomicWriteDetail = "";
  #walOpsSinceCheckpoint = 0;
  #walBytesSinceCheckpoint = 0;

  constructor({
    filePath,
    walFilePath,
    strictPersistenceMode,
    compactionMaxOps,
    compactionMaxBytes,
    helpers
  }) {
    this.#filePath = filePath;
    this.#walFilePath = walFilePath;
    this.#strictPersistenceMode = Boolean(strictPersistenceMode);
    this.#compactionMaxOps = Number.isFinite(compactionMaxOps) && compactionMaxOps > 0
      ? Math.floor(compactionMaxOps)
      : DEFAULT_COMPACTION_MAX_OPS;
    this.#compactionMaxBytes = Number.isFinite(compactionMaxBytes) && compactionMaxBytes > 0
      ? Math.floor(compactionMaxBytes)
      : DEFAULT_COMPACTION_MAX_BYTES;
    this.#helpers = helpers || {};

    this.#lastPersistence = this.#createPersistenceStatus({
      attempted: false,
      persisted: true,
      reason: "initial_state"
    });
    this.#writeQueue = Promise.resolve(this.#lastPersistence);
  }

  async listByOrg(orgId) {
    await this.#ensureLoaded();

    const jobs = [];
    for (const record of this.#records.values()) {
      if (record.orgId !== orgId) {
        continue;
      }
      jobs.push(this.#clone(record.job));
    }

    return {
      jobs,
      persistence: this.#clone(this.#lastPersistence)
    };
  }

  async findByOrgAndId(orgId, id) {
    await this.#ensureLoaded();

    const key = this.#helpers.recordKey(orgId, id);
    const record = this.#records.get(key);
    const matchesRequest = record && record.orgId === orgId && record.job?.id === id;

    return {
      job: matchesRequest ? this.#clone(record.job) : null,
      persistence: this.#clone(this.#lastPersistence)
    };
  }

  async findByCustomerSignOffTokenHash(tokenHash) {
    await this.#ensureLoaded();

    const normalizedTokenHash = normalizeLookupTokenHash(tokenHash);
    if (!normalizedTokenHash) {
      return {
        orgId: null,
        job: null,
        persistence: this.#clone(this.#lastPersistence)
      };
    }

    for (const record of this.#records.values()) {
      if (normalizeLookupTokenHash(record.job?.customerSignOff?.tokenHash) === normalizedTokenHash) {
        return {
          orgId: record.orgId,
          job: this.#clone(record.job),
          persistence: this.#clone(this.#lastPersistence)
        };
      }
    }

    return {
      orgId: null,
      job: null,
      persistence: this.#clone(this.#lastPersistence)
    };
  }

  async findBySmsConsentTokenHash(tokenHash) {
    await this.#ensureLoaded();

    const normalizedTokenHash = normalizeLookupTokenHash(tokenHash);
    if (!normalizedTokenHash) {
      return {
        orgId: null,
        job: null,
        persistence: this.#clone(this.#lastPersistence)
      };
    }

    for (const record of this.#records.values()) {
      if (normalizeLookupTokenHash(record.job?.smsConsent?.tokenHash) === normalizedTokenHash) {
        return {
          orgId: record.orgId,
          job: this.#clone(record.job),
          persistence: this.#clone(this.#lastPersistence)
        };
      }
    }

    return {
      orgId: null,
      job: null,
      persistence: this.#clone(this.#lastPersistence)
    };
  }

  async upsert(orgId, rawJob) {
    await this.#ensureLoaded();

    const normalizedJob = this.#helpers.normalizeJob(rawJob);
    if (!normalizedJob) {
      return {
        ok: false,
        status: 422,
        error: "Invalid job payload",
        persistence: this.#clone(this.#lastPersistence)
      };
    }

    if (this.#strictPersistenceMode) {
      return this.#runStrictUpsert(orgId, normalizedJob);
    }

    const validation = this.#validateUpsert(orgId, normalizedJob);
    if (!validation.ok) {
      return validation.result;
    }

    const record = this.#createRecord(orgId, normalizedJob);
    this.#records.set(validation.key, record);
    const persistence = await this.#appendUpsertOperation(record, this.#records);

    return {
      ok: true,
      status: 200,
      job: this.#clone(normalizedJob),
      persistence
    };
  }

  async deleteByOrg(orgId) {
    await this.#ensureLoaded();

    const normalizedOrgId = typeof orgId === "string" ? orgId.trim() : "";
    if (!normalizedOrgId) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: this.#clone(this.#lastPersistence)
      };
    }

    const deletion = this.#splitRecordsByOrg(normalizedOrgId);
    if (deletion.deletedJobs.length === 0) {
      return {
        ok: true,
        status: 200,
        deletedCount: 0,
        deletedJobs: [],
        persistence: this.#clone(this.#lastPersistence)
      };
    }

    if (this.#strictPersistenceMode) {
      return this.#runStrictDelete(normalizedOrgId, deletion);
    }

    this.#records = deletion.remainingRecords;
    const persistence = await this.#appendDeleteOperation(normalizedOrgId, this.#records);

    return {
      ok: true,
      status: 200,
      deletedCount: deletion.deletedJobs.length,
      deletedJobs: deletion.deletedJobs.map((job) => this.#clone(job)),
      persistence
    };
  }

  getPersistenceSnapshot() {
    return this.#clone(this.#lastPersistence);
  }

  async getReadinessStatus() {
    await this.#ensureLoaded();
    return {
      persistence: this.#clone(this.#lastPersistence)
    };
  }

  #createRecord(orgId, job) {
    return {
      orgId,
      job,
      updatedAt: new Date().toISOString(),
      encryptedFallback: null
    };
  }

  #createPersistenceStatus(input) {
    return this.#helpers.createPersistenceStatus(input);
  }

  #clone(value) {
    return this.#helpers.clone(value);
  }

  #validateUpsert(orgId, normalizedJob) {
    const key = this.#helpers.recordKey(orgId, normalizedJob.id);
    const existing = this.#records.get(key);
    const matchingExisting = existing && existing.orgId === orgId && existing.job?.id === normalizedJob.id
      ? existing
      : null;

    if (!matchingExisting && normalizedJob.status !== "draft") {
      return {
        ok: false,
        result: {
          ok: false,
          status: 409,
          error: "New jobs must start in draft status",
          persistence: this.#clone(this.#lastPersistence)
        }
      };
    }

    if (
      matchingExisting
      && !this.#helpers.isValidStatusTransition(matchingExisting.job.status, normalizedJob.status)
    ) {
      return {
        ok: false,
        result: {
          ok: false,
          status: 409,
          error: `Invalid status transition: ${matchingExisting.job.status} -> ${normalizedJob.status}`,
          persistence: this.#clone(this.#lastPersistence)
        }
      };
    }

    return {
      ok: true,
      key
    };
  }

  async #runStrictUpsert(orgId, normalizedJob) {
    const operation = this.#strictWriteQueue.then(async () => {
      const validation = this.#validateUpsert(orgId, normalizedJob);
      if (!validation.ok) {
        return validation.result;
      }

      const candidateRecords = new Map(this.#records);
      const candidateRecord = this.#createRecord(orgId, normalizedJob);
      candidateRecords.set(validation.key, candidateRecord);

      const persistence = await this.#appendUpsertOperation(candidateRecord, candidateRecords);
      if (!persistence.persisted) {
        return {
          ok: false,
          status: 503,
          error: `Durable persistence required in strict mode (${persistence.reason})`,
          persistence
        };
      }

      this.#records = candidateRecords;

      return {
        ok: true,
        status: 200,
        job: this.#clone(normalizedJob),
        persistence
      };
    });

    this.#strictWriteQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async #runStrictDelete(orgId, deletion) {
    const operation = this.#strictWriteQueue.then(async () => {
      const candidateRecords = deletion.remainingRecords instanceof Map
        ? new Map(deletion.remainingRecords)
        : new Map();
      const persistence = await this.#appendDeleteOperation(orgId, candidateRecords);
      if (!persistence.persisted) {
        return {
          ok: false,
          status: 503,
          error: `Durable persistence required in strict mode (${persistence.reason})`,
          persistence
        };
      }

      this.#records = candidateRecords;
      return {
        ok: true,
        status: 200,
        deletedCount: deletion.deletedJobs.length,
        deletedJobs: deletion.deletedJobs.map((job) => this.#clone(job)),
        persistence
      };
    });

    this.#strictWriteQueue = operation.then(() => undefined, () => undefined);
    return operation;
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
      const snapshotLoad = await this.#loadSnapshotRecords();
      const walReplay = await this.#replayWalRecords(snapshotLoad.records);

      this.#records = walReplay.records;
      this.#walOpsSinceCheckpoint = walReplay.walOps;
      this.#walBytesSinceCheckpoint = walReplay.walBytes;

      if (walReplay.status) {
        this.#lastPersistence = walReplay.status;
      } else if (snapshotLoad.status.reason === "new_store" && walReplay.walOps > 0) {
        this.#lastPersistence = this.#createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "durable"
        });
      } else {
        this.#lastPersistence = snapshotLoad.status;
      }

      const needsPolicyRewrite = snapshotLoad.needsPolicyRewrite || walReplay.needsPolicyRewrite;
      if (needsPolicyRewrite && snapshotLoad.status.persisted && !walReplay.status) {
        await this.#rewriteLoadedRecordsForPolicy();
      }
    } finally {
      this.#loaded = true;
      this.#loadPromise = null;
    }
  }

  async #loadSnapshotRecords() {
    try {
      const raw = await readFile(this.#filePath, "utf8");
      const parsed = this.#helpers.tryParseJson(raw);

      if (!parsed || !this.#helpers.isStoreSnapshot(parsed)) {
        const recovered = await this.#helpers.quarantineCorruptStoreFile(this.#filePath);
        return {
          records: new Map(),
          needsPolicyRewrite: false,
          status: this.#createPersistenceStatus({
            attempted: true,
            persisted: false,
            reason: recovered ? "corrupt_store_recovered" : "corrupt_store_unrecoverable"
          })
        };
      }

      const records = new Map();
      let needsPolicyRewrite = false;
      for (const entry of parsed.jobs) {
        const resolved = this.#helpers.deserializePersistedRecord(entry);
        if (!resolved.record) {
          continue;
        }
        if (resolved.needsPolicyRewrite) {
          needsPolicyRewrite = true;
        }

        records.set(this.#helpers.recordKey(resolved.record.orgId, resolved.record.job.id), resolved.record);
      }

      return {
        records,
        needsPolicyRewrite,
        status: this.#createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "durable"
        })
      };
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return {
          records: new Map(),
          needsPolicyRewrite: false,
          status: this.#createPersistenceStatus({
            attempted: true,
            persisted: true,
            reason: "new_store"
          })
        };
      }

      return {
        records: new Map(),
        needsPolicyRewrite: false,
        status: this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "snapshot_file_read_failed",
          detail: formatFilesystemErrorDetail(error)
        })
      };
    }
  }

  async #replayWalRecords(seedRecords) {
    const records = new Map(seedRecords);

    try {
      const raw = await readFile(this.#walFilePath, "utf8");
      const lines = raw.split(/\r?\n/u);
      const validLines = [];
      let walOps = 0;
      let walBytes = 0;
      let hasTailCorruption = false;
      let needsPolicyRewrite = false;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }

        const parsed = this.#helpers.tryParseJson(line);

        if (isWalDeleteEntry(parsed)) {
          for (const [key, record] of records.entries()) {
            if (record.orgId === parsed.orgId) {
              records.delete(key);
            }
          }

          validLines.push(line);
          walOps += 1;
          walBytes += Buffer.byteLength(`${line}\n`, "utf8");
          continue;
        }

        if (!isWalUpsertEntry(parsed)) {
          hasTailCorruption = true;
          break;
        }

        let resolved;
        try {
          resolved = this.#helpers.deserializePersistedRecord(parsed.record);
        } catch {
          hasTailCorruption = true;
          break;
        }

        if (!resolved.record) {
          hasTailCorruption = true;
          break;
        }
        if (resolved.needsPolicyRewrite) {
          needsPolicyRewrite = true;
        }

        validLines.push(line);
        records.set(this.#helpers.recordKey(resolved.record.orgId, resolved.record.job.id), resolved.record);
        walOps += 1;
        walBytes += Buffer.byteLength(`${line}\n`, "utf8");
      }

      if (hasTailCorruption) {
        const recovered = await this.#recoverWalTail(validLines);
        return {
          records,
          walOps,
          walBytes,
          needsPolicyRewrite,
          status: this.#createPersistenceStatus({
            attempted: true,
            persisted: recovered,
            reason: recovered ? "wal_tail_corrupt_recovered" : "wal_tail_corrupt_unrecoverable"
          })
        };
      }

      return {
        records,
        walOps,
        walBytes,
        needsPolicyRewrite,
        status: null
      };
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return {
          records,
          walOps: 0,
          walBytes: 0,
          needsPolicyRewrite: false,
          status: null
        };
      }

      return {
        records,
        walOps: 0,
        walBytes: 0,
        needsPolicyRewrite: false,
        status: this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "wal_file_read_failed",
          detail: formatFilesystemErrorDetail(error)
        })
      };
    }
  }

  async #recoverWalTail(validLines) {
    const backupPath = this.#helpers.buildCorruptStoreBackupPath(this.#walFilePath);
    try {
      await rename(this.#walFilePath, backupPath);
    } catch {
      return false;
    }

    if (validLines.length === 0) {
      return true;
    }

    return this.#writeAtomicFile(this.#walFilePath, `${validLines.join("\n")}\n`);
  }

  async #rewriteLoadedRecordsForPolicy(sourceRecords = this.#records) {
    const payload = {
      version: 1,
      jobs: Array.from(sourceRecords.values(), (record) => this.#helpers.serializeRecordForPersistence(record))
    };

    this.#writeQueue = this.#writeQueue.then(async () => {
      const snapshotWritten = await this.#writeAtomicFile(this.#filePath, JSON.stringify(payload, null, 2));
      if (!snapshotWritten) {
        return this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed",
          detail: this.#lastAtomicWriteDetail
        });
      }

      const walReset = await this.#writeAtomicFile(this.#walFilePath, "");
      if (!walReset) {
        return this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed",
          detail: this.#lastAtomicWriteDetail
        });
      }

      this.#walOpsSinceCheckpoint = 0;
      this.#walBytesSinceCheckpoint = 0;
      return this.#createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return this.#clone(status);
  }

  #splitRecordsByOrg(orgId) {
    const remainingRecords = new Map();
    const deletedJobs = [];

    for (const [key, record] of this.#records.entries()) {
      if (record.orgId === orgId) {
        deletedJobs.push(record.job);
        continue;
      }

      remainingRecords.set(key, record);
    }

    return {
      remainingRecords,
      deletedJobs
    };
  }

  async #appendUpsertOperation(record, recordsForCheckpoint) {
    const walEntry = {
      version: 1,
      type: "upsert",
      timestamp: new Date().toISOString(),
      record: this.#helpers.serializeRecordForPersistence(record)
    };
    const line = `${JSON.stringify(walEntry)}\n`;

    this.#writeQueue = this.#writeQueue.then(async () => {
      try {
        await mkdir(dirname(this.#walFilePath), { recursive: true });
        await appendFile(this.#walFilePath, line, { encoding: "utf8", mode: 0o600 });
      } catch (error) {
        return this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed",
          detail: formatFilesystemErrorDetail(error)
        });
      }

      this.#walOpsSinceCheckpoint += 1;
      this.#walBytesSinceCheckpoint += Buffer.byteLength(line, "utf8");

      if (this.#shouldCheckpoint()) {
        const checkpointSource = recordsForCheckpoint instanceof Map ? recordsForCheckpoint : this.#records;
        const checkpointed = await this.#checkpointFromQueue(checkpointSource);
        if (!checkpointed) {
          return this.#createPersistenceStatus({
            attempted: true,
            persisted: false,
            reason: "file_write_failed",
            detail: this.#lastAtomicWriteDetail
          });
        }
      }

      return this.#createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return this.#clone(status);
  }

  async #appendDeleteOperation(orgId, recordsForCheckpoint) {
    // Deletes must be journaled just like upserts. Previously a delete only
    // rewrote the snapshot and then truncated the WAL as two separate atomic
    // writes; a crash between those two writes left WAL upsert entries for
    // the deleted org that would replay on the next startup and resurrect
    // jobs a purge had already reported as removed.
    const walEntry = {
      version: 1,
      type: "delete",
      timestamp: new Date().toISOString(),
      orgId
    };
    const line = `${JSON.stringify(walEntry)}\n`;

    this.#writeQueue = this.#writeQueue.then(async () => {
      try {
        await mkdir(dirname(this.#walFilePath), { recursive: true });
        await appendFile(this.#walFilePath, line, { encoding: "utf8", mode: 0o600 });
      } catch (error) {
        return this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed",
          detail: formatFilesystemErrorDetail(error)
        });
      }

      this.#walOpsSinceCheckpoint += 1;
      this.#walBytesSinceCheckpoint += Buffer.byteLength(line, "utf8");

      // Unlike ordinary upserts (checkpointed only once the compaction
      // threshold is reached), a delete is checkpointed immediately so the
      // on-disk snapshot reflects the purge right away. The WAL entry
      // appended above already makes the delete crash-safe even if the
      // process dies before this checkpoint completes: replay applies the
      // "delete" entry against whatever snapshot exists on the next start.
      const checkpointSource = recordsForCheckpoint instanceof Map ? recordsForCheckpoint : this.#records;
      const checkpointed = await this.#checkpointFromQueue(checkpointSource);
      if (!checkpointed) {
        return this.#createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed",
          detail: this.#lastAtomicWriteDetail
        });
      }

      return this.#createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return this.#clone(status);
  }

  #shouldCheckpoint() {
    return this.#walOpsSinceCheckpoint >= this.#compactionMaxOps
      || this.#walBytesSinceCheckpoint >= this.#compactionMaxBytes;
  }

  async #checkpointFromQueue(sourceRecords) {
    const payload = {
      version: 1,
      jobs: Array.from(sourceRecords.values(), (record) => this.#helpers.serializeRecordForPersistence(record))
    };

    const snapshotWritten = await this.#writeAtomicFile(this.#filePath, JSON.stringify(payload, null, 2));
    if (!snapshotWritten) {
      return false;
    }

    const walReset = await this.#writeAtomicFile(this.#walFilePath, "");
    if (walReset) {
      this.#walOpsSinceCheckpoint = 0;
      this.#walBytesSinceCheckpoint = 0;
    }

    return true;
  }

  async #writeAtomicFile(filePath, body) {
    const temporaryPath = this.#helpers.buildTemporaryStorePath(filePath);
    this.#lastAtomicWriteDetail = "";
    try {
      await mkdir(dirname(filePath), { recursive: true });
      // Preserve an existing restrictive mode, or default new snapshot/WAL
      // files to 0600 so job data isn't left world-readable in journal mode.
      const targetFileMode = await readJournalStoreFileMode(filePath);
      await writeFile(temporaryPath, body, { encoding: "utf8", mode: targetFileMode });
      await rename(temporaryPath, filePath);
      return true;
    } catch (error) {
      this.#lastAtomicWriteDetail = formatFilesystemErrorDetail(error);
      try {
        await unlink(temporaryPath);
      } catch {
        // Ignore cleanup failure; original write error already handled.
      }
      return false;
    }
  }
}

async function readJournalStoreFileMode(filePath) {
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

function isWalUpsertEntry(value) {
  return Boolean(
    value
    && typeof value === "object"
    && value.type === "upsert"
    && value.record
    && typeof value.record === "object"
  );
}

function isWalDeleteEntry(value) {
  return Boolean(
    value
    && typeof value === "object"
    && value.type === "delete"
    && typeof value.orgId === "string"
    && value.orgId.trim().length > 0
  );
}

function normalizeLookupTokenHash(value) {
  if (typeof value === "string") {
    return value.trim().slice(0, 128);
  }

  return null;
}

function formatFilesystemErrorDetail(error) {
  if (!error || typeof error !== "object") {
    return "";
  }

  const code = sanitizeDiagnosticPart(error.code);
  const syscall = sanitizeDiagnosticPart(error.syscall);
  return [code, syscall].filter(Boolean).join(":").slice(0, 128);
}

function sanitizeDiagnosticPart(value) {
  if (typeof value !== "string") {
    return "";
  }

  return value.replace(/[^a-z0-9_:-]/gi, "").slice(0, 48);
}
