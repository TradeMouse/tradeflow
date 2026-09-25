import { JobStatus, createCustomer, createJob } from "./domain.js";

export class CreateJobUseCase {
  constructor({ repository }) {
    this.repository = repository;
  }

  async execute(input) {
    const customer = createCustomer(input.customer);
    const job = createJob({
      customer,
      tradeType: input.tradeType,
      laborRate: input.laborRate,
      transcript: input.transcript,
      photos: input.photos
    });
    return this.repository.save(job);
  }
}

export class ProcessJobVoiceNoteUseCase {
  constructor({ repository, transcriptionAdapter, aiExtractionAdapter }) {
    this.repository = repository;
    this.transcriptionAdapter = transcriptionAdapter;
    this.aiExtractionAdapter = aiExtractionAdapter;
  }

  async execute({ jobId, onStatusChange = async () => {} }) {
    const storedJob = await this.repository.findById(jobId);
    if (!storedJob) {
      throw new Error(`Job not found: ${jobId}`);
    }

    // Work on a local copy through the whole run instead of mutating the
    // object handed back by the repository - `findById` isn't guaranteed by
    // every implementation to return an isolated clone, so mutating it in
    // place risked corrupting whatever the repository holds internally.
    //
    // The four pipeline stages below used to each call `repository.save()`
    // before notifying `onStatusChange` - one save per stage, four per run.
    // Nothing in this codebase ever resumes a job from a mid-pipeline status
    // (there is no "was transcribing when the tab closed, pick back up"
    // code path anywhere), so those intermediate saves bought no
    // recoverability - only three extra round-trips to the repository,
    // which is a real network write when backed by `HttpJobRepository`.
    // `onStatusChange` already exists for callers that want per-stage
    // progress, so it still fires once per stage, in the same order; only
    // the terminal `ReadyForReview` state is persisted.
    let job = { ...storedJob, status: JobStatus.RecordingAdded };
    await onStatusChange(job.status);

    job = { ...job, status: JobStatus.Transcribing };
    await onStatusChange(job.status);
    const transcript = await this.transcriptionAdapter.transcribe({ transcript: job.rawTranscript });

    job = { ...job, status: JobStatus.Extracting };
    await onStatusChange(job.status);
    const draft = await this.aiExtractionAdapter.extract({ job, transcript });

    job = {
      ...job,
      status: JobStatus.ReadyForReview,
      rawTranscript: transcript,
      summary: draft.summary,
      lineItems: draft.lineItems,
      recommendedFollowUp: draft.recommendedFollowUp,
      customerMessage: draft.customerMessage
    };
    await onStatusChange(job.status);

    return this.repository.save(job);
  }
}

export class ApproveAndSendJobUseCase {
  constructor({ repository }) {
    this.repository = repository;
  }

  async execute({ jobId }) {
    const job = await this.repository.findById(jobId);
    if (!job) {
      throw new Error(`Job not found: ${jobId}`);
    }
    return this.repository.save({ ...job, status: JobStatus.Approved });
  }
}
