import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JournalBackedJobStore } from "../apps/backend/src/storage/journal-backed-job-store.js";
import { makeBackendJob as makeJob, makeCustomerSignOff, makeWalUpsertEntry } from "./helpers/job-fixtures.js";

function createStoreHelpers(overrides = {}) {
  return {
    clone: (value) => JSON.parse(JSON.stringify(value)),
    normalizeJob: (job) => job,
    recordKey: (orgId, id) => JSON.stringify([orgId, id]),
    createPersistenceStatus: ({ attempted, persisted, reason, detail }) => ({
      attempted: Boolean(attempted),
      persisted: Boolean(persisted),
      degraded: !persisted,
      reason,
      detail,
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
    quarantineCorruptStoreFile: async () => false,
    ...overrides
  };
}

async function createStoreFixture({
  snapshot,
  walEntries,
  walPathMode = "file",
  strictPersistenceMode = false,
  helpers = {}
} = {}) {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-journal-store-extra-"));
  const dataFile = join(tempDir, "jobs.json");
  const walFilePath = walPathMode === "directory"
    ? join(tempDir, "wal-dir")
    : `${dataFile}.wal.jsonl`;

  if (snapshot !== undefined) {
    await writeFile(dataFile, JSON.stringify(snapshot, null, 2), "utf8");
  }

  if (walPathMode === "directory") {
    await mkdir(walFilePath, { recursive: true });
  } else if (Array.isArray(walEntries)) {
    await writeFile(
      walFilePath,
      walEntries.map((entry) => JSON.stringify(entry)).join("\n"),
      "utf8"
    );
  }

  const store = new JournalBackedJobStore({
    filePath: dataFile,
    walFilePath,
    strictPersistenceMode,
    helpers: createStoreHelpers(helpers)
  });

  return {
    tempDir,
    dataFile,
    walFilePath,
    store
  };
}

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

test("journal store journals deletes so a crash between the WAL write and the checkpoint cannot resurrect purged jobs", async () => {
  // Simulates the exact crash window the delete-journaling bug left open:
  // the delete's WAL entry was durably appended, but the process died
  // before the checkpoint step rewrote the snapshot and reset the WAL. The
  // on-disk snapshot still has the old (pre-delete) job, and the WAL still
  // has both the original "upsert" entry for that job *and* the newly
  // appended "delete" entry after it.
  const survivorJob = makeJob("job-survivor");
  const purgedJob = makeJob("job-purged");

  const fixture = await createStoreFixture({
    snapshot: {
      version: 1,
      jobs: [
        { orgId: "org-demo", job: purgedJob, updatedAt: "2026-05-14T00:00:00.000Z" },
        { orgId: "org-other", job: survivorJob, updatedAt: "2026-05-14T00:00:00.000Z" }
      ]
    },
    walEntries: [
      makeWalUpsertEntry(purgedJob, { orgId: "org-demo" }),
      {
        version: 1,
        type: "delete",
        timestamp: "2026-05-14T00:05:00.000Z",
        orgId: "org-demo"
      }
    ]
  });

  const purgedResult = await fixture.store.listByOrg("org-demo");
  const survivorResult = await fixture.store.listByOrg("org-other");

  assert.deepEqual(purgedResult.jobs, []);
  assert.deepEqual(survivorResult.jobs.map((job) => job.id), [survivorJob.id]);
});

test("journal store checkpoints a delete immediately, and a later upsert can legitimately recreate a job in the purged org", async () => {
  const fixture = await createStoreFixture({});

  const jobBeforePurge = makeJob("job-before-purge");
  await fixture.store.upsert("org-demo", jobBeforePurge);

  const purgeResult = await fixture.store.deleteByOrg("org-demo");
  assert.equal(purgeResult.ok, true);
  assert.equal(purgeResult.deletedCount, 1);

  const persistedAfterPurge = JSON.parse(await readFile(fixture.dataFile, "utf8"));
  assert.deepEqual(persistedAfterPurge.jobs, []);

  const walAfterPurge = await readFile(fixture.walFilePath, "utf8");
  assert.equal(walAfterPurge, "");

  const recreatedJob = makeJob("job-recreated", { status: "draft" });
  const upsertResult = await fixture.store.upsert("org-demo", recreatedJob);
  assert.equal(upsertResult.ok, true);

  const listing = await fixture.store.listByOrg("org-demo");
  assert.deepEqual(listing.jobs.map((job) => job.id), [recreatedJob.id]);
});

test("journal store creates snapshot and WAL files with owner-only permissions", async () => {
  const fixture = await createStoreFixture({});

  await fixture.store.upsert("org-demo", makeJob("job-perm-check"));
  await fixture.store.deleteByOrg("org-demo");

  const snapshotStat = await stat(fixture.dataFile);
  const walStat = await stat(fixture.walFilePath);
  assert.equal(snapshotStat.mode & 0o777, 0o600);
  assert.equal(walStat.mode & 0o777, 0o600);
});

test("journal store loads snapshot records and resolves token lookups", async () => {
  const signOff = makeCustomerSignOff({
    tokenHash: "signoff-token-hash-custom"
  });
  const smsConsent = {
    tokenHash: "sms-consent-token-hash-custom",
    status: "approved",
    requestedPhone: "555-0101"
  };
  const jobWithTokens = makeJob("job-lookup-a", {
    customerSignOff: signOff,
    smsConsent
  });
  const otherJob = makeJob("job-lookup-b", {
    customer: { name: "Other Customer", phone: "555-0102", address: "12 Birch" }
  });
  const { store } = await createStoreFixture({
    snapshot: {
      version: 1,
      jobs: [
        {
          orgId: "org-demo",
          job: jobWithTokens,
          updatedAt: "2026-05-14T00:00:00.000Z"
        },
        {
          orgId: "org-demo",
          job: otherJob,
          updatedAt: "2026-05-14T00:00:00.000Z"
        }
      ]
    }
  });

  const listResult = await store.listByOrg("org-demo");
  assert.equal(listResult.jobs.length, 2);
  assert.equal(listResult.persistence.persisted, true);
  assert.equal(listResult.persistence.reason, "durable");

  const orgLookup = await store.findByOrgAndId("org-demo", jobWithTokens.id);
  assert.equal(orgLookup.job.id, jobWithTokens.id);
  assert.equal(orgLookup.job.customerSignOff.tokenHash, signOff.tokenHash);

  const signOffLookup = await store.findByCustomerSignOffTokenHash(` ${signOff.tokenHash} `);
  assert.equal(signOffLookup.orgId, "org-demo");
  assert.equal(signOffLookup.job.id, jobWithTokens.id);

  const smsLookup = await store.findBySmsConsentTokenHash(smsConsent.tokenHash);
  assert.equal(smsLookup.orgId, "org-demo");
  assert.equal(smsLookup.job.id, jobWithTokens.id);

  const blankSignOffLookup = await store.findByCustomerSignOffTokenHash("   ");
  assert.equal(blankSignOffLookup.job, null);

  const readiness = await store.getReadinessStatus();
  assert.equal(readiness.persistence.reason, "durable");
});

test("journal store upserts jobs and validates payloads", async () => {
  const { store } = await createStoreFixture({
    helpers: {
      isValidStatusTransition: () => false
    }
  });

  const invalidPayload = await store.upsert("org-demo", null);
  assert.equal(invalidPayload.ok, false);
  assert.equal(invalidPayload.status, 422);

  const rejectedNewJob = await store.upsert("org-demo", makeJob("job-upsert-reject", { status: "approved" }));
  assert.equal(rejectedNewJob.ok, false);
  assert.equal(rejectedNewJob.status, 409);

  const acceptedDraftJob = makeJob("job-upsert-draft");
  const created = await store.upsert("org-demo", acceptedDraftJob);
  assert.equal(created.ok, true);
  assert.equal(created.status, 200);
  assert.equal(created.persistence.persisted, true);

  const stored = await store.findByOrgAndId("org-demo", acceptedDraftJob.id);
  assert.equal(stored.job.id, acceptedDraftJob.id);
  assert.equal(stored.persistence.reason, "durable");

  const invalidTransition = await store.upsert("org-demo", makeJob("job-upsert-draft", { status: "approved" }));
  assert.equal(invalidTransition.ok, false);
  assert.equal(invalidTransition.status, 409);
  assert.match(invalidTransition.error, /Invalid status transition/);
});

test("journal store reports wal read failures and strict write failures", async () => {
  const { store: readFailureStore } = await createStoreFixture({
    snapshot: {
      version: 1,
      jobs: [
        {
          orgId: "org-demo",
          job: makeJob("job-read-failure"),
          updatedAt: "2026-05-14T00:00:00.000Z"
        }
      ]
    },
    walPathMode: "directory"
  });

  const listResult = await readFailureStore.listByOrg("org-demo");
  assert.equal(listResult.jobs.length, 1);
  assert.equal(listResult.persistence.persisted, false);
  assert.equal(listResult.persistence.reason, "wal_file_read_failed");

  const { store: strictWriteStore } = await createStoreFixture({
    strictPersistenceMode: true,
    walPathMode: "directory"
  });

  const strictUpsert = await strictWriteStore.upsert("org-demo", makeJob("job-strict-upsert"));
  assert.equal(strictUpsert.ok, false);
  assert.equal(strictUpsert.status, 503);
  assert.match(strictUpsert.error, /Durable persistence required in strict mode/);
});

test("journal store delete handles invalid org ids and no-op deletions", async () => {
  const { store } = await createStoreFixture({
    snapshot: {
      version: 1,
      jobs: [
        {
          orgId: "org-demo",
          job: makeJob("job-delete-target"),
          updatedAt: "2026-05-14T00:00:00.000Z"
        },
        {
          orgId: "org-other",
          job: makeJob("job-delete-keep", {
            customer: { name: "Other Customer", phone: "555-0102", address: "12 Birch" }
          }),
          updatedAt: "2026-05-14T00:00:00.000Z"
        }
      ]
    }
  });

  const invalidDelete = await store.deleteByOrg("");
  assert.equal(invalidDelete.ok, false);
  assert.equal(invalidDelete.status, 422);

  const noOpDelete = await store.deleteByOrg("org-missing");
  assert.equal(noOpDelete.ok, true);
  assert.equal(noOpDelete.deletedCount, 0);

  const appliedDelete = await store.deleteByOrg("org-demo");
  assert.equal(appliedDelete.ok, true);
  assert.equal(appliedDelete.deletedCount, 1);

  const remaining = await store.listByOrg("org-other");
  assert.equal(remaining.jobs.length, 1);
});
