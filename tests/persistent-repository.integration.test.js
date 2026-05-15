import test from "node:test";
import assert from "node:assert/strict";
import { HeuristicAIExtractionAdapter, MockTranscriptionAdapter } from "../apps/web/src/adapters.js";
import { JobStatus } from "../apps/web/src/domain.js";
import { BrowserStorageJobRepository } from "../apps/web/src/infrastructure/browser-storage-job-repository.js";
import { ApproveAndSendJobUseCase, CreateJobUseCase, ProcessJobVoiceNoteUseCase } from "../apps/web/src/use-cases.js";

class FakeStorage {
  #items = new Map();
  #throwOnGet;
  #throwOnSet;

  constructor({ throwOnGet = false, throwOnSet = false } = {}) {
    this.#throwOnGet = throwOnGet;
    this.#throwOnSet = throwOnSet;
  }

  getItem(key) {
    if (this.#throwOnGet) {
      throw new Error("Simulated getItem failure");
    }
    return this.#items.has(key) ? this.#items.get(key) : null;
  }

  setItem(key, value) {
    if (this.#throwOnSet) {
      throw new Error("Simulated setItem failure");
    }
    this.#items.set(key, String(value));
  }

  removeItem(key) {
    this.#items.delete(key);
  }

  seedItem(key, value) {
    this.#items.set(key, String(value));
  }
}

test("persists job records across repository instances", async () => {
  const storage = new FakeStorage();
  const storageKey = "tradeflow.integration.persistence";

  const repositoryA = new BrowserStorageJobRepository({ storage, storageKey });
  const createJob = new CreateJobUseCase({ repository: repositoryA });

  const created = await createJob.execute({
    customer: { name: "A. Tech", phone: "555-0199", address: "24 Cedar Ave" },
    tradeType: "Plumbing",
    laborRate: 100,
    transcript: "Fixed trap leak. Labor took one hour. Parts were 40 dollars.",
    photos: []
  });

  const repositoryB = new BrowserStorageJobRepository({ storage, storageKey });
  const loaded = await repositoryB.findById(created.id);

  assert.ok(loaded);
  assert.equal(loaded.id, created.id);
  assert.equal(loaded.customer.name, "A. Tech");
  assert.equal(loaded.status, JobStatus.Draft);
  assert.equal(loaded.rawTranscript, "");
  assert.equal(created.persistence.persisted, true);
  assert.equal(created.persistence.attempted, true);

  // Verify repository returns clones and does not expose mutable references.
  loaded.customer.name = "Mutated Value";
  const loadedAgain = await repositoryB.findById(created.id);
  assert.equal(loadedAgain.customer.name, "A. Tech");

  const updatedDraft = {
    ...loadedAgain,
    rawTranscript: "Local transcript that should not be persisted."
  };
  const savedDraft = await repositoryB.save(updatedDraft);
  assert.equal(savedDraft.persistence.persisted, true);
  assert.equal(savedDraft.persistence.attempted, true);

  const persistedEnvelope = JSON.parse(storage.getItem(storageKey));
  assert.equal(persistedEnvelope.jobs[0].rawTranscript, "");

  const repositoryC = new BrowserStorageJobRepository({ storage, storageKey });
  const persistedUpdatedDraft = await repositoryC.findById(created.id);
  assert.equal(persistedUpdatedDraft.rawTranscript, "");
  assert.equal(persistedUpdatedDraft.status, JobStatus.Draft);

  const allJobs = await repositoryC.list();
  assert.equal(allJobs.length, 1);
  assert.equal(allJobs[0].id, created.id);
});

test("keeps workflow state durable through process and approval flow", async () => {
  const storage = new FakeStorage();
  const storageKey = "tradeflow.integration.workflow";

  const repositoryCreate = new BrowserStorageJobRepository({ storage, storageKey });
  const createJob = new CreateJobUseCase({ repository: repositoryCreate });

  const initial = await createJob.execute({
    customer: { name: "Sarah Martinez", phone: "555-0148", address: "118 Oak Street" },
    tradeType: "Plumbing",
    laborRate: 95,
    transcript: "Replaced leaking kitchen faucet supply line. Labor took two hours. Parts were eighty-five dollars. Recommend checking water pressure next visit.",
    photos: []
  });

  const repositoryProcess = new BrowserStorageJobRepository({ storage, storageKey });
  const processJobVoiceNote = new ProcessJobVoiceNoteUseCase({
    repository: repositoryProcess,
    transcriptionAdapter: new MockTranscriptionAdapter(),
    aiExtractionAdapter: new HeuristicAIExtractionAdapter()
  });

  const processed = await processJobVoiceNote.execute({ jobId: initial.id });
  assert.equal(processed.status, JobStatus.ReadyForReview);
  assert.ok(processed.summary.length > 0);
  assert.ok(processed.lineItems.length > 0);

  const repositoryApprove = new BrowserStorageJobRepository({ storage, storageKey });
  const approveAndSendJob = new ApproveAndSendJobUseCase({ repository: repositoryApprove });
  const approved = await approveAndSendJob.execute({ jobId: initial.id });

  assert.equal(approved.status, JobStatus.Approved);

  const repositoryVerify = new BrowserStorageJobRepository({ storage, storageKey });
  const persisted = await repositoryVerify.findById(initial.id);
  assert.equal(persisted.status, JobStatus.Approved);
  assert.equal(persisted.rawTranscript, "");
});

test("falls back to in-memory durability and reports failed persistent writes", async () => {
  const storage = new FakeStorage({ throwOnSet: true });
  const storageKey = "tradeflow.integration.setitem-failure";

  const repository = new BrowserStorageJobRepository({ storage, storageKey });
  const createJob = new CreateJobUseCase({ repository });

  const created = await createJob.execute({
    customer: { name: "Fallback User", phone: "555-0110", address: "10 State St" },
    tradeType: "Electrical",
    laborRate: 110,
    transcript: "Repaired outlet wiring. Labor took one hour.",
    photos: []
  });

  const loaded = await repository.findById(created.id);
  assert.ok(loaded);
  assert.equal(loaded.id, created.id);
  assert.equal(loaded.rawTranscript, created.rawTranscript);
  assert.equal(created.persistence.persisted, false);
  assert.equal(created.persistence.attempted, true);
  assert.equal(storage.getItem(storageKey), null);
});

test("handles getItem failures without throwing and returns safe defaults", async () => {
  const storage = new FakeStorage({ throwOnGet: true });
  const storageKey = "tradeflow.integration.getitem-failure";
  const repository = new BrowserStorageJobRepository({ storage, storageKey });

  const loaded = await repository.findById("missing");
  const listed = await repository.list();

  assert.equal(loaded, null);
  assert.deepEqual(listed, []);
});

test("rejects tampered persisted records and clears malformed payloads", async () => {
  const storage = new FakeStorage();
  const storageKey = "tradeflow.integration.tamper-guard";

  storage.seedItem(storageKey, JSON.stringify({
    version: 2,
    jobs: [
      {
        id: "tampered-1",
        customer: { name: "Tampered", phone: "555-9999" },
        tradeType: "Plumbing",
        laborRate: 95,
        rawTranscript: "Injected transcript",
        status: JobStatus.Approved,
        summary: "Injected summary",
        lineItems: [],
        recommendedFollowUp: "",
        customerMessage: "Injected message",
        createdAt: "2026-05-14T00:00:00.000Z"
      }
    ]
  }));

  const repository = new BrowserStorageJobRepository({ storage, storageKey });
  const tampered = await repository.findById("tampered-1");
  assert.equal(tampered, null);
  assert.deepEqual(await repository.list(), []);

  storage.seedItem(storageKey, "{invalid-json");
  const corruptedRepository = new BrowserStorageJobRepository({ storage, storageKey });
  assert.deepEqual(await corruptedRepository.list(), []);
  assert.equal(storage.getItem(storageKey), null);
});

test("scrubs stored transcripts during read migration and rewrites sanitized payload", async () => {
  const storage = new FakeStorage();
  const storageKey = "tradeflow.integration.transcript-scrub";

  storage.seedItem(storageKey, JSON.stringify({
    version: 2,
    jobs: [
      {
        id: "job-1",
        customer: { name: "Migration User" },
        tradeType: "Plumbing",
        laborRate: 95,
        rawTranscript: "Sensitive transcript that should be removed.",
        status: JobStatus.Draft,
        summary: "Draft summary",
        lineItems: [],
        recommendedFollowUp: "",
        customerMessage: "",
        createdAt: "2026-05-14T00:00:00.000Z"
      }
    ]
  }));

  const repository = new BrowserStorageJobRepository({ storage, storageKey });
  const migrated = await repository.findById("job-1");
  assert.ok(migrated);
  assert.equal(migrated.rawTranscript, "");

  const rewritten = JSON.parse(storage.getItem(storageKey));
  assert.equal(rewritten.jobs[0].rawTranscript, "");
});

