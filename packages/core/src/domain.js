export const JobStatus = Object.freeze({
  Draft: "draft",
  RecordingAdded: "recording_added",
  Transcribing: "transcribing",
  Extracting: "extracting",
  ReadyForReview: "ready_for_review",
  Approved: "approved",
  CustomerSignedOff: "customer_signed_off",
  Scheduled: "scheduled",
  InProgress: "in_progress",
  Completed: "completed",
  NeedsFollowUp: "needs_follow_up"
});

export function createCustomer({ name, phone, address, email }) {
  return {
    name: String(name || "").trim(),
    phone: String(phone || "").trim(),
    address: String(address || "").trim(),
    email: String(email || "").trim()
  };
}

export function createJob({ customer, tradeType, laborRate, transcript = "", photos = [] }) {
  return {
    id: cryptoSafeId(),
    customer,
    tradeType,
    laborRate: Number(laborRate || 0),
    rawTranscript: transcript.trim(),
    photos,
    status: JobStatus.Draft,
    summary: "",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "",
    createdAt: new Date().toISOString()
  };
}

export function createLineItem({ description, quantity, unitPrice }) {
  const cleanQuantity = Number(quantity || 0);
  const cleanUnitPrice = Number(unitPrice || 0);
  return {
    description,
    quantity: cleanQuantity,
    unitPrice: cleanUnitPrice,
    total: cleanQuantity * cleanUnitPrice
  };
}

export function calculateInvoiceTotal(lineItems) {
  return lineItems.reduce((sum, item) => sum + item.total, 0);
}

function cryptoSafeId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `job-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
