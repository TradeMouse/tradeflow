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
    const job = await this.repository.findById(jobId);
    if (!job) {
      throw new Error(`Job not found: ${jobId}`);
    }

    await this.#transition(job, JobStatus.RecordingAdded, onStatusChange);
    await this.#transition(job, JobStatus.Transcribing, onStatusChange);
    const transcript = await this.transcriptionAdapter.transcribe({ transcript: job.rawTranscript });

    await this.#transition(job, JobStatus.Extracting, onStatusChange);
    const draft = await this.aiExtractionAdapter.extract({ job, transcript });

    Object.assign(job, {
      rawTranscript: transcript,
      summary: draft.summary,
      lineItems: draft.lineItems,
      recommendedFollowUp: draft.recommendedFollowUp,
      customerMessage: draft.customerMessage
    });

    await this.#transition(job, JobStatus.ReadyForReview, onStatusChange);
    return this.repository.save(job);
  }

  async #transition(job, status, onStatusChange) {
    job.status = status;
    await this.repository.save(job);
    await onStatusChange(status);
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
    job.status = JobStatus.Approved;
    return this.repository.save(job);
  }
}
