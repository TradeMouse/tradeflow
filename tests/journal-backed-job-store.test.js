import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JournalBackedJobStore } from "../apps/backend/src/storage/journal-backed-job-store.js";
import { makeBackendJob as makeJob, makeWalUpsertEntry } from "./helpers/job-fixtures.js";

test("journal store recovers when WAL entry deserialization throws", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-journal-store-test-"));
  const dataFile = join(tempDir, "jobs.json");
  const walFile = `${dataFile}.wal.jsonl`;
  const validJob = makeJob("job-wal-valid");
  const invalidJob = makeJob("job-wal-invalid");

  await writeFile(
    walFile,
    [
      JSON.stringify(makeWalUpsertEntry(validJob)),
      JSON.stringify(makeWalUpsertEntry(invalidJob))
    ].join("\n"),
    "utf8"
  );

  const store = new JournalBackedJobStore({
    filePath: dataFile,
    walFilePath: walFile,
    strictPersistenceMode: true,
    helpers: {
      clone: (value) => JSON.parse(JSON.stringify(value)),
      normalizeJob: (job) => job,
      recordKey: (orgId, id) => JSON.stringify([orgId, id]),
      createPersistenceStatus: ({ attempted, persisted, reason }) => ({
        attempted: Boolean(attempted),
        persisted: Boolean(persisted),
        degraded: !persisted,
        reason,
        updatedAt: "2026-05-14T00:00:00.000Z"
      }),
      isValidStatusTransition: () => true,
      tryParseJson: (raw) => {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      },
      isStoreSnapshot: (value) => Boolean(value && Array.isArray(value.jobs)),
      deserializePersistedRecord: (entry) => {
        if (entry?.job?.id === invalidJob.id) {
          throw new Error("simulated deserialization failure");
        }

        return {
          record: entry,
          needsPolicyRewrite: false
        };
      },
      serializeRecordForPersistence: (record) => record,
      buildTemporaryStorePath: (filePath) => `${filePath}.tmp-test`,
      buildCorruptStoreBackupPath: (filePath) => `${filePath}.corrupt-test`,
      quarantineCorruptStoreFile: async () => false
    }
  });

  const listResult = await store.listByOrg("org-demo");
  assert.deepEqual(listResult.jobs.map((job) => job.id), [validJob.id]);
  assert.equal(listResult.persistence.persisted, true);
  assert.equal(listResult.persistence.reason, "wal_tail_corrupt_recovered");

  const walText = await readFile(walFile, "utf8");
  assert.equal(walText, `${JSON.stringify(makeWalUpsertEntry(validJob))}\n`);

  const files = await readdir(tempDir);
  assert.equal(files.includes("jobs.json.wal.jsonl.corrupt-test"), true);
});

test("journal store deletes all jobs for an org and rewrites the snapshot", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-journal-store-delete-test-"));
  const dataFile = join(tempDir, "jobs.json");
  const walFile = `${dataFile}.wal.jsonl`;

  await writeFile(
    dataFile,
    JSON.stringify({
      version: 1,
      jobs: [
        {
          orgId: "org-demo",
          job: makeJob("job-delete-a"),
          updatedAt: "2026-05-14T00:00:00.000Z"
        },
        {
          orgId: "org-other",
          job: makeJob("job-delete-b", { customer: { name: "Other Customer", phone: "555-0102", address: "12 Birch" } }),
          updatedAt: "2026-05-14T00:00:00.000Z"
        }
      ]
    }, null, 2),
    "utf8"
  );

  const store = new JournalBackedJobStore({
    filePath: dataFile,
    walFilePath: walFile,
    strictPersistenceMode: false,
    helpers: {
      clone: (value) => JSON.parse(JSON.stringify(value)),
      normalizeJob: (job) => job,
      recordKey: (orgId, id) => JSON.stringify([orgId, id]),
      createPersistenceStatus: ({ attempted, persisted, reason }) => ({
        attempted: Boolean(attempted),
        persisted: Boolean(persisted),
        degraded: !persisted,
        reason,
        updatedAt: "2026-05-14T00:00:00.000Z"
      }),
      isValidStatusTransition: () => true,
      tryParseJson: (raw) => {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      },
      isStoreSnapshot: (value) => Boolean(value && Array.isArray(value.jobs)),
      deserializePersistedRecord: (entry) => ({
        record: entry,
        needsPolicyRewrite: false
      }),
      serializeRecordForPersistence: (record) => record,
      buildTemporaryStorePath: (filePath) => `${filePath}.tmp-test`,
      buildCorruptStoreBackupPath: (filePath) => `${filePath}.corrupt-test`,
      quarantineCorruptStoreFile: async () => false
    }
  });

  const purgeResult = await store.deleteByOrg("org-demo");
  assert.equal(purgeResult.ok, true);
  assert.equal(purgeResult.deletedCount, 1);
  assert.equal(purgeResult.deletedJobs[0].id, "job-delete-a");

  const remainingDemo = await store.listByOrg("org-demo");
  const remainingOther = await store.listByOrg("org-other");
  assert.equal(remainingDemo.jobs.length, 0);
  assert.equal(remainingOther.jobs.length, 1);

  const persisted = JSON.parse(await readFile(dataFile, "utf8"));
  assert.deepEqual(
    persisted.jobs.map((entry) => entry.job.id),
    ["job-delete-b"]
  );
});
