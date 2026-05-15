import test from "node:test";
import assert from "node:assert/strict";
import { HeuristicAIExtractionAdapter, MockTranscriptionAdapter } from "../apps/web/src/adapters.js";
import { JobStatus, calculateInvoiceTotal } from "../apps/web/src/domain.js";
import { InMemoryJobRepository } from "../apps/web/src/repository.js";
import { ApproveAndSendJobUseCase, CreateJobUseCase, ProcessJobVoiceNoteUseCase } from "../apps/web/src/use-cases.js";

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

