export class InMemoryJobRepository {
  #jobs = new Map();

  async save(job) {
    this.#jobs.set(job.id, structuredClone(job));
    return structuredClone(job);
  }

  async findById(id) {
    const job = this.#jobs.get(id);
    return job ? structuredClone(job) : null;
  }

  async list() {
    return Array.from(this.#jobs.values()).map((job) => structuredClone(job));
  }
}
