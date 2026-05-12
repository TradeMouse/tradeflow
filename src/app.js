import { calculateInvoiceTotal } from "./domain.js";
import { HeuristicAIExtractionAdapter, HtmlDocumentAdapter, MockTranscriptionAdapter } from "./adapters.js";
import { InMemoryJobRepository } from "./repository.js";
import { ApproveAndSendJobUseCase, CreateJobUseCase, ProcessJobVoiceNoteUseCase } from "./use-cases.js";

const repository = new InMemoryJobRepository();
const documentAdapter = new HtmlDocumentAdapter();
const createJob = new CreateJobUseCase({ repository });
const processJobVoiceNote = new ProcessJobVoiceNoteUseCase({
  repository,
  transcriptionAdapter: new MockTranscriptionAdapter(),
  aiExtractionAdapter: new HeuristicAIExtractionAdapter()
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

let currentJobId = null;
let photos = [];

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setBusy(true);

  const input = readForm();
  const job = await createJob.execute(input);
  currentJobId = job.id;

  const processed = await processJobVoiceNote.execute({
    jobId: job.id,
    onStatusChange: async (status) => renderStatus(status)
  });

  renderDraft(processed);
  setBusy(false);
});

approveButton.addEventListener("click", async () => {
  if (!currentJobId) return;
  const approved = await approveAndSendJob.execute({ jobId: currentJobId });
  renderStatus(approved.status);
  approveButton.textContent = "Approved";
  approveButton.disabled = true;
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
      row.innerHTML = `
        <span>${item.description}</span>
        <span>${item.quantity} x ${documentAdapter.formatCurrency(item.unitPrice)}</span>
        <strong>${documentAdapter.formatCurrency(item.total)}</strong>
      `;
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
