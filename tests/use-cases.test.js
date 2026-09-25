import test from "node:test";
import assert from "node:assert/strict";
import { HeuristicAIExtractionAdapter, MockTranscriptionAdapter } from "../apps/web/src/adapters.js";
import { JobStatus, calculateInvoiceTotal } from "../apps/web/src/domain.js";
import { InMemoryJobRepository } from "../apps/web/src/repository.js";
import { ApproveAndSendJobUseCase, CreateJobUseCase, ProcessJobVoiceNoteUseCase } from "../apps/web/src/use-cases.js";

// Deliberately returns the *live* stored object from `findById` (no clone)
// so a use-case that mutates in place would corrupt this repository's own
// storage - unlike `InMemoryJobRepository`/`BrowserStorageJobRepository`,
// which both clone defensively and would mask that bug.
class NonCloningRepository {
  #jobs = new Map();
  saveCallCount = 0;

  async save(job) {
    this.saveCallCount += 1;
    this.#jobs.set(job.id, job);
    return job;
  }

  async findById(id) {
    return this.#jobs.get(id) || null;
  }
}

test("processes a voice note through the job pipeline", async () => {
  const repository = new InMemoryJobRepository();
  const createJob = new CreateJobUseCase({ repository });
  const processJobVoiceNote = new ProcessJobVoiceNoteUseCase({
    repository,
    transcriptionAdapter: new MockTranscriptionAdapter(),
    aiExtractionAdapter: new HeuristicAIExtractionAdapter()
  });

  const job = await createJob.execute({
    customer: { name: "Sarah Martinez", phone: "555-0148", address: "118 Oak Street" },
    tradeType: "Plumbing",
    laborRate: 95,
    transcript: "Replaced leaking kitchen faucet supply line. Labor took two hours. Parts were eighty-five dollars. Recommend checking water pressure next visit.",
    photos: []
  });

  const statuses = [];
  const processed = await processJobVoiceNote.execute({
    jobId: job.id,
    onStatusChange: async (status) => statuses.push(status)
  });

  assert.deepEqual(statuses, [
    JobStatus.RecordingAdded,
    JobStatus.Transcribing,
    JobStatus.Extracting,
    JobStatus.ReadyForReview
  ]);
  assert.equal(processed.status, JobStatus.ReadyForReview);
  assert.equal(processed.lineItems.length, 2);
  assert.equal(calculateInvoiceTotal(processed.lineItems), 275);
  assert.match(processed.customerMessage, /Hi Sarah/);
  assert.match(processed.customerMessage, /\$275/);
});

test("approves a ready job", async () => {
  const repository = new InMemoryJobRepository();
  const createJob = new CreateJobUseCase({ repository });
  const approveAndSendJob = new ApproveAndSendJobUseCase({ repository });

  const job = await createJob.execute({
    customer: { name: "Nick", phone: "555-0101", address: "12 Main" },
    tradeType: "Electrical",
    laborRate: 120,
    transcript: "Inspected panel. Labor took one hour.",
    photos: []
  });

  const approved = await approveAndSendJob.execute({ jobId: job.id });

  assert.equal(approved.status, JobStatus.Approved);
});

test("processes a voice note with a single terminal save, without mutating the stored job in place (L5)", async () => {
  const repository = new NonCloningRepository();
  const createJob = new CreateJobUseCase({ repository });
  const processJobVoiceNote = new ProcessJobVoiceNoteUseCase({
    repository,
    transcriptionAdapter: new MockTranscriptionAdapter(),
    aiExtractionAdapter: new HeuristicAIExtractionAdapter()
  });

  const created = await createJob.execute({
    customer: { name: "Sarah Martinez", phone: "555-0148", address: "118 Oak Street" },
    tradeType: "Plumbing",
    laborRate: 95,
    transcript: "Replaced leaking kitchen faucet supply line. Labor took two hours. Parts were eighty-five dollars. Recommend checking water pressure next visit.",
    photos: []
  });
  repository.saveCallCount = 0;

  // Capture the exact object `findById` will hand back mid-run, before the
  // use-case ever sees it, so we can assert it comes back untouched.
  const storedJobRef = await repository.findById(created.id);
  const snapshotBeforeProcessing = structuredClone(storedJobRef);

  const statuses = [];
  const processed = await processJobVoiceNote.execute({
    jobId: created.id,
    onStatusChange: async (status) => statuses.push(status)
  });

  assert.deepEqual(statuses, [
    JobStatus.RecordingAdded,
    JobStatus.Transcribing,
    JobStatus.Extracting,
    JobStatus.ReadyForReview
  ]);
  assert.equal(processed.status, JobStatus.ReadyForReview);
  assert.equal(repository.saveCallCount, 1, "should persist once at the end of the run, not once per stage");
  assert.deepEqual(
    storedJobRef,
    snapshotBeforeProcessing,
    "the object returned by findById() must not be mutated in place while processing"
  );
});

test("approving a job saves a new object rather than mutating the one returned by findById (L5)", async () => {
  const repository = new NonCloningRepository();
  const createJob = new CreateJobUseCase({ repository });
  const approveAndSendJob = new ApproveAndSendJobUseCase({ repository });

  const created = await createJob.execute({
    customer: { name: "Nick", phone: "555-0101", address: "12 Main" },
    tradeType: "Electrical",
    laborRate: 120,
    transcript: "Inspected panel. Labor took one hour.",
    photos: []
  });

  const storedJobRef = await repository.findById(created.id);
  const snapshotBeforeApproval = structuredClone(storedJobRef);

  const approved = await approveAndSendJob.execute({ jobId: created.id });

  assert.equal(approved.status, JobStatus.Approved);
  assert.equal(storedJobRef.status, snapshotBeforeApproval.status, "must not mutate the object findById() returned");
  assert.notEqual(approved, storedJobRef, "save() must be called with a new object, not the mutated original");
});

test("JobStatus includes customer_signed_off so core's vocabulary matches the backend's status machine (L4)", () => {
  assert.equal(JobStatus.CustomerSignedOff, "customer_signed_off");
});

test("throws when processing an unknown job", async () => {
  const processJobVoiceNote = new ProcessJobVoiceNoteUseCase({
    repository: new InMemoryJobRepository(),
    transcriptionAdapter: new MockTranscriptionAdapter(),
    aiExtractionAdapter: new HeuristicAIExtractionAdapter()
  });

  await assert.rejects(
    () => processJobVoiceNote.execute({ jobId: "missing" }),
    /Job not found/
  );
});

