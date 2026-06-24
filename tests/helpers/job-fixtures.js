export function makeBackendJob(id, overrides = {}) {
  return {
    id,
    customer: {
      name: "Seed Customer",
      phone: "555-0101",
      address: "10 Oak Street"
    },
    tradeType: "Plumbing",
    laborRate: 95,
    rawTranscript: "Initial transcript",
    photos: [],
    status: "draft",
    scheduledFor: "",
    assignedTo: "",
    summary: "",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "",
    customerSignOff: null,
    createdAt: "2026-05-14T00:00:00.000Z",
    ...overrides
  };
}

export function makeCustomerSignOff(overrides = {}) {
  return {
    tokenHash: "signoff-token-hash",
    issuedAt: "2026-05-14T00:00:00.000Z",
    expiresAt: "2026-05-21T00:00:00.000Z",
    status: "pending",
    viewedAt: "",
    signedOffAt: "",
    approvedAt: "",
    approvedByName: "",
    approvalNote: "",
    note: "",
    updatedAt: "2026-05-14T00:00:00.000Z",
    deliveryChannel: "sms",
    ...overrides
  };
}

export function makeWalUpsertEntry(job, overrides = {}) {
  return {
    version: 1,
    type: "upsert",
    timestamp: overrides.timestamp || "2026-05-14T00:00:00.000Z",
    record: {
      orgId: overrides.orgId || "org-demo",
      job,
      updatedAt: overrides.updatedAt || "2026-05-14T00:00:00.000Z"
    }
  };
}

export function makeHttpRepositoryJob(overrides = {}) {
  return {
    id: overrides.id || "job-http-1",
    customer: {
      name: "A. Customer",
      phone: "555-0101",
      address: "10 Oak Street",
      ...(overrides.customer || {})
    },
    tradeType: overrides.tradeType || "Plumbing",
    laborRate: overrides.laborRate ?? 95,
    rawTranscript: overrides.rawTranscript || "Repaired valve and tested pressure.",
    photos: overrides.photos || [],
    status: overrides.status || "draft",
    scheduledFor: overrides.scheduledFor || "",
    assignedTo: overrides.assignedTo || "",
    summary: overrides.summary || "Draft summary",
    lineItems: overrides.lineItems || [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 }
    ],
    recommendedFollowUp: overrides.recommendedFollowUp || "Inspect in 30 days.",
    customerMessage: overrides.customerMessage || "Work complete.",
    customerSignOff: overrides.customerSignOff ?? null,
    createdAt: overrides.createdAt || "2026-05-14T00:00:00.000Z"
  };
}

export function makeMobileJob(id = "job-mobile-1", overrides = {}) {
  return {
    id,
    customer: {
      name: "Alex Customer",
      phone: "+15550007777",
      address: "42 Service Lane"
    },
    tradeType: "plumbing",
    laborRate: 125,
    status: "ready_for_review",
    summary: "Summary",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "Default message",
    rawTranscript: "",
    scheduledFor: "",
    assignedTo: "",
    customerSignOff: null,
    photos: [],
    createdAt: new Date().toISOString(),
    ...overrides
  };
}

export function makeProviderJob(overrides = {}) {
  return {
    customer: {
      name: "Sarah Martinez",
      phone: "555-0148",
      address: "118 Oak Street"
    },
    tradeType: "Plumbing",
    laborRate: 95,
    rawTranscript: "",
    ...overrides
  };
}
