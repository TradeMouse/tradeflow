import { calculateInvoiceTotal } from "./domain.js";
import {
  HtmlDocumentAdapter,
  ProviderReadyStructuredExtractionAdapter,
  ProviderReadyTranscriptionAdapter
} from "./adapters.js";
import { BrowserStorageJobRepository } from "./infrastructure/browser-storage-job-repository.js";
import { HttpJobRepository } from "./infrastructure/http-job-repository.js";
import { ApproveAndSendJobUseCase, CreateJobUseCase, ProcessJobVoiceNoteUseCase } from "./use-cases.js";

let persistenceWarning = null;
const repository = createRepository({
  onPersistenceStatusChange: (status) => {
    applyPersistenceStatus(status);
  }
});
const documentAdapter = new HtmlDocumentAdapter();
const transcriptionProvider = globalThis.tradeflowProviders?.transcription;
const extractionProvider = globalThis.tradeflowProviders?.extraction;
const createJob = new CreateJobUseCase({ repository });
const processJobVoiceNote = new ProcessJobVoiceNoteUseCase({
  repository,
  transcriptionAdapter: new ProviderReadyTranscriptionAdapter({
    provider: transcriptionProvider
  }),
  aiExtractionAdapter: new ProviderReadyStructuredExtractionAdapter({
    provider: extractionProvider
  })
});
const approveAndSendJob = new ApproveAndSendJobUseCase({ repository });

const form = document.querySelector("#jobForm");
const pipelineStatus = document.querySelector("#pipelineStatus");
const draftLayout = document.querySelector("#draftLayout");
const emptyState = document.querySelector("#emptyState");
const approveButton = document.querySelector("#approveButton");
const photoInput = document.querySelector("#photoInput");
const photoStrip = document.querySelector("#photoStrip");
const recordButton = document.querySelector("#recordButton");
const loadSample = document.querySelector("#loadSample");
persistenceWarning = document.querySelector("#persistenceWarning");

let currentJobId = null;
let photos = [];

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setBusy(true);

  try {
    const input = readForm();
    const job = await createJob.execute(input);
    applyPersistenceStatus(job.persistence);
    currentJobId = job.id;

    const processed = await processJobVoiceNote.execute({
      jobId: job.id,
      onStatusChange: async (status) => renderStatus(status)
    });
    applyPersistenceStatus(processed.persistence);

    renderDraft(processed);
  } finally {
    void refreshPersistenceWarning();
    setBusy(false);
  }
});

approveButton.addEventListener("click", async () => {
  if (!currentJobId) return;
  const approved = await approveAndSendJob.execute({ jobId: currentJobId });
  applyPersistenceStatus(approved.persistence);
  renderStatus(approved.status);
  approveButton.textContent = "Approved";
  approveButton.disabled = true;
  void refreshPersistenceWarning();
});

recordButton.addEventListener("click", () => {
  const transcript = document.querySelector("#voiceTranscript");
  transcript.value = "Repaired leaking hose bib, replaced worn gasket and tightened the exterior fitting. Labor took 1.5 hours. Parts were 28 dollars. Recommend insulating the faucet before the first freeze.";
  renderStatus("recording_added");
});

loadSample.addEventListener("click", () => {
  document.querySelector("#customerName").value = "Sarah Martinez";
  document.querySelector("#customerPhone").value = "555-0148";
  document.querySelector("#customerAddress").value = "118 Oak Street";
  document.querySelector("#tradeType").value = "Plumbing";
  document.querySelector("#laborRate").value = "95";
  document.querySelector("#voiceTranscript").value = "Replaced leaking kitchen faucet supply line and installed a new shutoff valve. Labor took two hours. Parts were eighty-five dollars for the valve, braided line, and fittings. Recommend checking water pressure next visit.";
});

photoInput.addEventListener("change", () => {
  photos = Array.from(photoInput.files || []).map((file) => ({
    name: file.name,
    url: URL.createObjectURL(file)
  }));
  renderPhotos();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    void refreshPersistenceWarning();
  }
});

void refreshPersistenceWarning();

function readForm() {
  return {
    customer: {
      name: document.querySelector("#customerName").value,
      phone: document.querySelector("#customerPhone").value,
      address: document.querySelector("#customerAddress").value
    },
    tradeType: document.querySelector("#tradeType").value,
    laborRate: Number(document.querySelector("#laborRate").value),
    transcript: document.querySelector("#voiceTranscript").value,
    photos
  };
}

function renderStatus(status) {
  pipelineStatus.textContent = status.replaceAll("_", " ");
  document.querySelectorAll(".pipeline-step").forEach((step) => {
    const stepName = step.dataset.step;
    step.classList.toggle("active", stepName === status);
    step.classList.toggle("complete", isComplete(stepName, status));
  });
}

function renderDraft(job) {
  emptyState.classList.add("hidden");
  draftLayout.classList.remove("hidden");
  approveButton.disabled = false;
  approveButton.textContent = "Approve";

  document.querySelector("#summaryTitle").textContent = `${job.tradeType} closeout`;
  document.querySelector("#jobSummary").textContent = job.summary;
  document.querySelector("#invoiceCustomer").textContent = `${job.customer.name} - ${job.customer.address}`;
  document.querySelector("#customerMessage").textContent = job.customerMessage;

  const total = calculateInvoiceTotal(job.lineItems);
  document.querySelector("#invoiceTotal").textContent = documentAdapter.formatCurrency(total);
  document.querySelector("#lineItems").replaceChildren(
    ...job.lineItems.map((item) => {
      const row = document.createElement("div");
      row.className = "line-item";
      const description = document.createElement("span");
      description.textContent = item.description;

      const quantityAndRate = document.createElement("span");
      quantityAndRate.textContent = `${item.quantity} x ${documentAdapter.formatCurrency(item.unitPrice)}`;

      const total = document.createElement("strong");
      total.textContent = documentAdapter.formatCurrency(item.total);

      row.replaceChildren(description, quantityAndRate, total);
      return row;
    })
  );
}

function renderPhotos() {
  photoStrip.replaceChildren(
    ...photos.map((photo) => {
      const image = document.createElement("img");
      image.src = photo.url;
      image.alt = photo.name;
      return image;
    })
  );
}

function setBusy(isBusy) {
  form.querySelector(".primary-button").disabled = isBusy;
  form.querySelector(".primary-button").textContent = isBusy ? "Generating..." : "Generate draft";
}

function isComplete(stepName, currentStatus) {
  const order = ["draft", "recording_added", "transcribing", "extracting", "ready_for_review", "approved"];
  return order.indexOf(stepName) < order.indexOf(currentStatus);
}

function renderPersistenceWarning(isDegraded) {
  if (!persistenceWarning) return;
  persistenceWarning.classList.toggle("hidden", !isDegraded);
}

function normalizePersistenceSignal(signal) {
  if (typeof signal === "boolean") {
    return signal;
  }

  if (!signal || typeof signal !== "object") {
    return null;
  }

  if (typeof signal.degraded === "boolean") {
    return signal.degraded;
  }

  if (typeof signal.isDegraded === "boolean") {
    return signal.isDegraded;
  }

  if (typeof signal.mode === "string") {
    if (signal.mode === "degraded") return true;
    if (signal.mode === "durable") return false;
  }

  if (typeof signal.state === "string") {
    if (signal.state === "degraded") return true;
    if (signal.state === "durable") return false;
  }

  return null;
}

function applyPersistenceStatus(status) {
  const normalized = normalizePersistenceSignal(status);
  if (typeof normalized === "boolean") {
    renderPersistenceWarning(normalized);
    return true;
  }
  return false;
}

async function refreshPersistenceWarning() {
  const statusReader = repository?.getPersistenceStatus;
  if (typeof statusReader === "function") {
    try {
      const status = await statusReader.call(repository);
      if (applyPersistenceStatus(status)) {
        return;
      }
    } catch {
      renderPersistenceWarning(true);
      return;
    }
  }

  const degradedChecker = repository?.isPersistenceDegraded;
  if (typeof degradedChecker === "function") {
    try {
      renderPersistenceWarning(Boolean(await degradedChecker.call(repository)));
      return;
    } catch {
      renderPersistenceWarning(true);
      return;
    }
  }

  renderPersistenceWarning(isLocalStorageDurable() === false);
}

function createRepository({ onPersistenceStatusChange }) {
  const repositoryConfig = globalThis.tradeflowConfig?.repository || {};
  const mode = typeof repositoryConfig.mode === "string"
    ? repositoryConfig.mode.toLowerCase()
    : "";

  const useHttpRepository = mode === "http" || repositoryConfig.useHttpRepository === true;

  if (useHttpRepository) {
    return new HttpJobRepository({
      baseUrl: repositoryConfig.baseUrl,
      authToken: repositoryConfig.authToken,
      orgId: repositoryConfig.orgId,
      onPersistenceStatusChange
    });
  }

  return new BrowserStorageJobRepository({ onPersistenceStatusChange });
}
function isLocalStorageDurable() {
  try {
    if (!globalThis.localStorage) {
      return false;
    }

    const key = "__tradeflow_storage_probe__";
    globalThis.localStorage.setItem(key, "ok");
    globalThis.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

