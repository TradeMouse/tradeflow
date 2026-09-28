import test from "node:test";
import assert from "node:assert/strict";
import {
  applyVoiceEditInstructions,
  appendVoiceTranscriptToScopeNotes,
  canSendEstimate,
  buildEditableJobUpdate,
  createEditableJobForm,
  hasEstimateRevisionChanges,
  hasSuccessfulDelivery,
  isEstimateRevisionCandidate,
  isJobSendRetryable,
  isPlaceholderCustomerName,
  parseVoiceNumberWord,
  parseVoiceQuantity,
  prepareEstimateRevision,
  summarizeVoiceEditChanges
} from "../apps/mobile/src/jobs/job-editing.js";

const BASE_JOB = Object.freeze({
  id: "job-edit-1",
  customer: {
    name: "New Customer",
    phone: "",
    address: "",
    email: ""
  },
  tradeType: "general",
  laborRate: 95,
  status: "draft",
  summary: "Urgency: Normal",
  lineItems: [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 95,
      total: 95
    }
  ],
  recommendedFollowUp: "Confirm estimate details.",
  customerMessage: "",
  rawTranscript: "",
  photos: [],
  createdAt: "2026-05-20T23:20:00.000Z"
});

test("createEditableJobForm treats New Customer as an editable placeholder", () => {
  const form = createEditableJobForm(BASE_JOB);

  assert.equal(form.customerName, "");
  assert.equal(form.tradeType, "general");
  assert.equal(form.laborRate, "95");
  assert.equal(form.lineItems[0].description, "Initial site assessment");
});

test("buildEditableJobUpdate preserves backend-valid placeholder name when customer name is blank", () => {
  const form = createEditableJobForm(BASE_JOB);
  const updated = buildEditableJobUpdate(BASE_JOB, {
    ...form,
    customerName: "",
    customerPhone: "555-0101",
    customerEmail: "customer@example.com",
    customerAddress: "100 Main St"
  });

  assert.equal(updated.customer.name, "New Customer");
  assert.equal(updated.customer.phone, "555-0101");
  assert.equal(updated.customer.address, "100 Main St");
  assert.equal(updated.customer.email, "customer@example.com");
});

test("buildEditableJobUpdate saves edited core fields and recomputes line totals", () => {
  const updated = buildEditableJobUpdate(BASE_JOB, {
    customerName: "Alex Customer",
    customerPhone: "+15550101",
    customerEmail: "alex@example.com",
    customerAddress: "42 Service Lane",
    tradeType: "plumbing",
    laborRate: "125.50",
    status: "ready_for_review",
    summary: "Replace leaking valve",
    recommendedFollowUp: "Return for pressure check.",
    customerMessage: "Estimate ready.",
    lineItems: [
      {
        _editKey: "line-item-local-1",
        description: "Repair labor",
        quantity: "2",
        unitPrice: "125.5"
      },
      {
        description: "Parts",
        quantity: "1",
        unitPrice: "35"
      }
    ]
  });

  assert.equal(updated.customer.name, "Alex Customer");
  assert.equal(updated.customer.email, "alex@example.com");
  assert.equal(updated.tradeType, "plumbing");
  assert.equal(updated.laborRate, 125.5);
  assert.equal(updated.status, "ready_for_review");
  assert.equal(updated.summary, "Replace leaking valve");
  assert.equal(updated.recommendedFollowUp, "Return for pressure check.");
  assert.equal(updated.customerMessage, "Estimate ready.");
  assert.deepEqual(updated.lineItems, [
    {
      description: "Repair labor",
      quantity: 2,
      unitPrice: 125.5,
      total: 251
    },
    {
      description: "Parts",
      quantity: 1,
      unitPrice: 35,
      total: 35
    }
  ]);
});

test("appendVoiceTranscriptToScopeNotes appends transcript into editable scope notes", () => {
  assert.equal(
    appendVoiceTranscriptToScopeNotes("Existing note", "Customer says kitchen sink is leaking."),
    "Existing note\nCustomer says kitchen sink is leaking."
  );
  assert.equal(
    appendVoiceTranscriptToScopeNotes("", "Customer says furnace stopped overnight."),
    "Customer says furnace stopped overnight."
  );
});

test("applyVoiceEditInstructions applies explicit spoken field updates without clearing existing draft values", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Change labor rate to 145. Customer name is Jordan Lee. Phone number is 555-222-3333. Email is jordan@example.com. Address is 19 Pine Road. Summary is Replace the leaking shutoff valve. Recommended follow up is Schedule pressure test tomorrow. Customer message is Your estimate is ready. Add two hours of diagnostic labor."
  );

  assert.equal(updated.laborRate, 145);
  assert.equal(updated.customer.name, "Jordan Lee");
  assert.equal(updated.customer.phone, "555-222-3333");
  assert.equal(updated.customer.email, "jordan@example.com");
  assert.equal(updated.customer.address, "19 Pine Road");
  assert.equal(updated.summary, "Replace the leaking shutoff valve");
  assert.equal(updated.recommendedFollowUp, "Schedule pressure test tomorrow");
  assert.equal(updated.customerMessage, "Your estimate is ready");
  assert.equal(updated.lineItems.length, 2);
  assert.equal(updated.lineItems[0].description, "Initial site assessment");
  assert.equal(updated.lineItems[1].description, "diagnostic labor");
  assert.equal(updated.lineItems[1].quantity, 2);
  assert.equal(updated.lineItems[1].unitPrice, 145);
  assert.equal(updated.lineItems[1].total, 290);
});

test("applyVoiceEditInstructions preserves existing line-item money when fields are stored as numbers", () => {
  // Regression test for a critical bug: normalizeLineItemsForSave read
  // item.quantity/unitPrice through the mobile sanitizeString(value,
  // fallback) contract, which returns the fallback for any non-string
  // input. Backend jobs store these fields as numbers, so a voice capture
  // on a real backend job silently zeroed every existing line-item price
  // (unitPrice -> 0, total -> 0) and persisted the zeroed estimate with no
  // warning to the contractor.
  const numericLineItemJob = {
    ...BASE_JOB,
    lineItems: [
      { description: "Initial site assessment", quantity: 1, unitPrice: 95, total: 95 },
      { description: "Parts", quantity: 2, unitPrice: 42.5, total: 85 }
    ]
  };

  const updated = applyVoiceEditInstructions(numericLineItemJob, "Change labor rate to 150.");

  assert.equal(updated.laborRate, 150);
  assert.deepEqual(updated.lineItems, [
    { description: "Initial site assessment", quantity: 1, unitPrice: 95, total: 95 },
    { description: "Parts", quantity: 2, unitPrice: 42.5, total: 85 }
  ]);
});

test("summarizeVoiceEditChanges lists the fields changed by voice edits", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Change labor rate to 145. Customer name is Jordan Lee. Phone number is 555-222-3333. Email is jordan@example.com. Address is 19 Pine Road. Summary is Replace the leaking shutoff valve. Recommended follow up is Schedule pressure test tomorrow. Customer message is Your estimate is ready. Add two hours of diagnostic labor."
  );

  const summary = summarizeVoiceEditChanges(BASE_JOB, updated);
  assert.deepEqual(
    summary.map((item) => item.label),
    [
      "Customer name",
      "Phone number",
      "Email address",
      "Job location",
      "Labor rate",
      "Scope summary",
      "Follow-up notes",
      "Customer message",
      "Estimate items"
    ]
  );
});

test("send eligibility supports approved recovery before delivery succeeds", () => {
  assert.equal(canSendEstimate({ ...BASE_JOB, status: "ready_for_review" }), true);
  assert.equal(isJobSendRetryable({ ...BASE_JOB, status: "approved", delivery: null }), true);
  assert.equal(canSendEstimate({ ...BASE_JOB, status: "approved", delivery: null }), true);
  assert.equal(
    canSendEstimate({ ...BASE_JOB, status: "approved", delivery: { status: "failed" } }),
    true
  );
  assert.equal(
    hasSuccessfulDelivery({ ...BASE_JOB, status: "approved", delivery: { status: "sent" } }),
    true
  );
  assert.equal(
    isJobSendRetryable({ ...BASE_JOB, status: "approved", delivery: { status: "sent" } }),
    false
  );
  assert.equal(
    canSendEstimate({ ...BASE_JOB, status: "approved", delivery: { status: "sent" } }),
    false
  );
  assert.equal(canSendEstimate({ ...BASE_JOB, status: "draft" }), false);
});

test("sent and signed-off estimates can be prepared as clean revisions", () => {
  const sentJob = {
    ...BASE_JOB,
    status: "approved",
    delivery: { status: "sent" },
    customerSignOff: { status: "pending", tokenHash: "old-token" }
  };
  const signedOffJob = {
    ...BASE_JOB,
    status: "customer_signed_off",
    delivery: { status: "sent" },
    customerSignOff: { status: "approved", tokenHash: "old-token" }
  };

  assert.equal(isEstimateRevisionCandidate(sentJob), true);
  assert.equal(isEstimateRevisionCandidate(signedOffJob), true);
  assert.equal(isEstimateRevisionCandidate({ ...BASE_JOB, status: "ready_for_review" }), false);
  assert.equal(canSendEstimate(signedOffJob), false);

  const revision = prepareEstimateRevision(signedOffJob);

  assert.notEqual(revision, signedOffJob);
  assert.equal(revision.status, "ready_for_review");
  assert.equal(revision.delivery, null);
  assert.equal(revision.customerSignOff, null);
  assert.equal(canSendEstimate(revision), true);
  assert.equal(signedOffJob.delivery.status, "sent");
  assert.equal(signedOffJob.customerSignOff.status, "approved");
  assert.equal(hasEstimateRevisionChanges(signedOffJob, signedOffJob), false);
  assert.equal(
    hasEstimateRevisionChanges(signedOffJob, { ...signedOffJob, summary: "Updated estimate scope" }),
    true
  );
});

test("applyVoiceEditInstructions parses half quantities and strips blank saved items", () => {
  const quantityUpdated = applyVoiceEditInstructions(
    {
      ...BASE_JOB,
      lineItems: [
        {
          description: "",
          quantity: "",
          unitPrice: ""
        },
        {
          description: "Inspection",
          quantity: "1",
          unitPrice: "95"
        }
      ]
    },
    "Add one and a half hours of diagnostic labor for 145."
  );

  assert.equal(quantityUpdated.lineItems.length, 2);
  assert.deepEqual(quantityUpdated.lineItems[1], {
    description: "diagnostic labor",
    quantity: 1.5,
    unitPrice: 145,
    total: 217.5
  });

  const pricedUpdated = applyVoiceEditInstructions(
    BASE_JOB,
    "Add line item replacement parts at 35 x 2."
  );

  assert.equal(pricedUpdated.lineItems.length, 2);
  assert.deepEqual(pricedUpdated.lineItems[1], {
    description: "replacement parts",
    quantity: 2,
    unitPrice: 35,
      total: 70
    });
});

test("job editing helpers normalize sparse jobs and blank transcripts", () => {
  assert.equal(appendVoiceTranscriptToScopeNotes("Existing note", ""), "Existing note");
  assert.equal(isPlaceholderCustomerName(" new customer "), true);
  assert.equal(isPlaceholderCustomerName("Alex Customer"), false);
  assert.deepEqual(summarizeVoiceEditChanges(null, null), []);
  assert.equal(hasEstimateRevisionChanges(null, null), false);

  const emptyForm = createEditableJobForm(null);
  assert.equal(emptyForm.customerName, "");
  assert.equal(emptyForm.tradeType, "general");
  assert.equal(emptyForm.laborRate, "");
  assert.deepEqual(emptyForm.lineItems, [
    {
      description: "",
      quantity: "1",
      unitPrice: "0"
    }
  ]);

  const sparseJob = {
    ...BASE_JOB,
    customer: {
      name: "New Customer",
      phone: "",
      email: "",
      address: ""
    },
    tradeType: "",
    laborRate: "not-a-number",
    scheduledFor: "",
    assignedTo: "",
    summary: "",
    recommendedFollowUp: "",
    customerMessage: "",
    lineItems: [
      {
        description: "",
        quantity: "",
        unitPrice: ""
      },
      {
        description: "Broken valve",
        quantity: "-3",
        unitPrice: "foo"
      }
    ]
  };

  const blankTranscriptUpdate = applyVoiceEditInstructions(sparseJob, "   ");
  assert.equal(blankTranscriptUpdate.customer.name, "New Customer");
  assert.deepEqual(blankTranscriptUpdate.lineItems, [
    {
      description: "Broken valve",
      quantity: 1,
      unitPrice: 0,
      total: 0
    }
  ]);

  const halfQuantityUpdate = applyVoiceEditInstructions(sparseJob, "Add 3 hours of inspection.");
  assert.deepEqual(halfQuantityUpdate.lineItems[1], {
    description: "inspection",
    quantity: 3,
    unitPrice: 0,
    total: 0
  });

  const updated = buildEditableJobUpdate(sparseJob, {
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    customerAddress: "",
    tradeType: "",
    laborRate: "bad",
    scheduledFor: "",
    assignedTo: "",
    summary: "",
    recommendedFollowUp: "",
    customerMessage: "",
    lineItems: [
      {
        description: "",
        quantity: "",
        unitPrice: ""
      },
      {
        description: "Replacement filter",
        quantity: "2",
        unitPrice: "35"
      }
    ]
  });

  assert.equal(updated.tradeType, "general");
  assert.equal(updated.laborRate, 0);
  assert.deepEqual(updated.lineItems, [
    {
      description: "Replacement filter",
      quantity: 2,
      unitPrice: 35,
      total: 70
    }
  ]);
  assert.equal(hasSuccessfulDelivery(sparseJob), false);
  assert.equal(isEstimateRevisionCandidate(sparseJob), false);
  assert.equal(isJobSendRetryable(sparseJob), false);
  assert.equal(prepareEstimateRevision(sparseJob), sparseJob);
});

test("applyVoiceEditInstructions parses priced line items with quantity multipliers", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Add inspection for 50 x 3."
  );

  assert.equal(updated.lineItems.length, 2);
  assert.deepEqual(updated.lineItems[1], {
    description: "inspection",
    quantity: 3,
    unitPrice: 50,
    total: 150
  });
});

test("job editing quantity helpers cover half and word parsing", () => {
  assert.equal(parseVoiceQuantity("half", 1), 0.5);
  assert.equal(parseVoiceQuantity("one and a half", 1), 1.5);
  assert.equal(parseVoiceQuantity("3.25", 1), 3.25);
  assert.equal(parseVoiceQuantity("bad", 2), 2);
  assert.equal(parseVoiceNumberWord("twenty one", 0), 21);
  assert.equal(parseVoiceNumberWord("fifty", 0), 50);
});

test("applyVoiceEditInstructions covers alternate aliases for contact, summary, and dispatch commands", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Set labor rate 175. Customer is Sam Smith. Contact number is 555-444-5555. Email is sam@example.com. Service address is 99 Pine Road. Scope notes to Replace the panel. Follow-up notes to Call before arrival. Message to customer is We'll be there. Schedule for 2026-07-04. Assigned to Casey. Add half hour of diagnostic labor for 175."
  );

  assert.equal(updated.laborRate, 175);
  assert.equal(updated.customer.name, "Sam Smith");
  assert.equal(updated.customer.phone, "555-444-5555");
  assert.equal(updated.customer.email, "sam@example.com");
  assert.equal(updated.customer.address, "99 Pine Road");
  assert.equal(updated.summary, "Replace the panel");
  assert.equal(updated.recommendedFollowUp, "Call before arrival");
  assert.equal(updated.customerMessage, "We'll be there");
  assert.equal(updated.scheduledFor, "2026-07-04");
  assert.equal(updated.assignedTo, "Casey");
  assert.equal(updated.lineItems.length, 2);
  assert.equal(updated.lineItems[1].description, "half hour of diagnostic labor");
  assert.equal(updated.lineItems[1].quantity, 1);
  assert.equal(updated.lineItems[1].unitPrice, 175);
  assert.equal(updated.lineItems[1].total, 175);
});

test("applyVoiceEditInstructions covers alternate aliases and priced line-item phrasing", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Client name is Riley Stone. Contact number is 555-888-4444. Email is riley@example.com. Service address is 77 Pine Rd. Job scope is Replace the gas valve. Recommended follow up is Call after parts arrive. Message to customer is We'll text tomorrow. Schedule for 2026-07-05. Dispatcher is Morgan. Include a line item filter replacement for 48 x 2."
  );

  assert.equal(updated.customer.name, "Riley Stone");
  assert.equal(updated.customer.phone, "555-888-4444");
  assert.equal(updated.customer.email, "riley@example.com");
  assert.equal(updated.customer.address, "77 Pine Rd");
  assert.equal(updated.summary, "Replace the gas valve");
  assert.equal(updated.recommendedFollowUp, "Call after parts arrive");
  assert.equal(updated.customerMessage, "We'll text tomorrow");
  assert.equal(updated.scheduledFor, "2026-07-05");
  assert.equal(updated.assignedTo, "Morgan");
  assert.equal(updated.lineItems.length, 2);
  assert.deepEqual(updated.lineItems[1], {
    description: "filter replacement",
    quantity: 2,
    unitPrice: 48,
    total: 96
  });
});

test("applyVoiceEditInstructions schedules today/tomorrow without clearing existing schedule", () => {
  // Regression: optional connector `(?:is|to|for|on|=|:)?` used to match the
  // leading "to" inside today/tomorrow, normalize returned "", and PUT wiped
  // the prior scheduledFor while the contractor was trying to schedule.
  const scheduledJob = {
    ...BASE_JOB,
    scheduledFor: "2026-06-30",
    assignedTo: "Mike"
  };

  const tomorrowJob = applyVoiceEditInstructions(scheduledJob, "Schedule for tomorrow.");
  assert.match(tomorrowJob.scheduledFor, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(tomorrowJob.scheduledFor, "");
  assert.notEqual(tomorrowJob.scheduledFor, "2026-06-30");
  assert.equal(tomorrowJob.assignedTo, "Mike");
  assert.deepEqual(tomorrowJob.lineItems, scheduledJob.lineItems);
  assert.equal(tomorrowJob.summary, scheduledJob.summary);

  const todayJob = applyVoiceEditInstructions(scheduledJob, "scheduled for today");
  assert.match(todayJob.scheduledFor, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(todayJob.scheduledFor, "");
  assert.equal(todayJob.assignedTo, "Mike");

  // Ambiguous spoken dates must not clear an existing schedule.
  const ambiguous = applyVoiceEditInstructions(
    scheduledJob,
    "Need to schedule this job for next Tuesday."
  );
  assert.equal(ambiguous.scheduledFor, "2026-06-30");
  assert.equal(ambiguous.assignedTo, "Mike");

  // "dispatch for <date>" is schedule, not assignment.
  const dispatchFor = applyVoiceEditInstructions(scheduledJob, "dispatch for tomorrow");
  assert.match(dispatchFor.scheduledFor, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(dispatchFor.assignedTo, "Mike");
});

test("job editing helpers normalize sparse null jobs and blank transcripts", () => {
  const blankTranscriptUpdate = applyVoiceEditInstructions(null, "   ");
  assert.deepEqual(blankTranscriptUpdate.customer, {});
  assert.deepEqual(blankTranscriptUpdate.lineItems, []);

  const nullForm = createEditableJobForm(null);
  assert.equal(nullForm.customerName, "");
  assert.equal(nullForm.tradeType, "general");
  assert.equal(nullForm.laborRate, "");
  assert.deepEqual(nullForm.lineItems, [
    {
      description: "",
      quantity: "1",
      unitPrice: "0"
    }
  ]);

  const rebuilt = buildEditableJobUpdate(null, null);
  assert.equal(rebuilt.tradeType, "general");
  assert.equal(rebuilt.laborRate, 0);
  assert.deepEqual(rebuilt.lineItems, [
    {
      description: "Labor",
      quantity: 1,
      unitPrice: 0,
      total: 0
    }
  ]);
  assert.equal(hasEstimateRevisionChanges(null, null), false);
});

test("summarizeVoiceEditChanges ignores equivalent values after normalization", () => {
  const before = {
    ...BASE_JOB,
    customer: {
      ...BASE_JOB.customer,
      name: "Riley Stone",
      phone: "555-888-4444",
      email: "riley@example.com",
      address: "77 Pine Rd"
    },
    tradeType: "general",
    laborRate: 95,
    scheduledFor: "2026-06-24",
    assignedTo: "Dana",
    summary: "Replace the valve",
    recommendedFollowUp: "Call after parts arrive",
    customerMessage: "We'll text tomorrow",
    lineItems: [
      {
        description: "Labor",
        quantity: 1,
        unitPrice: 95,
        total: 95
      }
    ]
  };
  const after = {
    ...before,
    customer: {
      ...before.customer,
      name: "  riley stone  ",
      phone: "555-888-4444",
      email: "RILEY@EXAMPLE.COM",
      address: "77 Pine Rd"
    },
    tradeType: "GENERAL",
    laborRate: 95,
    scheduledFor: "2026-06-24",
    assignedTo: " dana ",
    summary: " Replace the valve ",
    recommendedFollowUp: "CALL AFTER PARTS ARRIVE",
    customerMessage: "We'll text tomorrow",
    lineItems: [
      {
        description: "Labor",
        quantity: 1,
        unitPrice: 95
      }
    ]
  };

  assert.deepEqual(summarizeVoiceEditChanges(before, after), []);
  assert.equal(hasEstimateRevisionChanges(before, after), false);
});
