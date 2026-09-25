import { sanitizeString } from "../utils/sanitize.js";
import { normalizeScheduleDateValue } from "./scheduling.js";

const PLACEHOLDER_CUSTOMER_NAME = "New Customer";

export {
  PLACEHOLDER_CUSTOMER_NAME,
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
  prepareEstimateRevision,
  parseVoiceNumberWord,
  parseVoiceQuantity,
  summarizeVoiceEditChanges
};

function createEditableJobForm(job) {
  const customer = job?.customer && typeof job.customer === "object" ? job.customer : {};
  const customerName = sanitizeString(customer.name, "");

  return {
    customerName: isPlaceholderCustomerName(customerName) ? "" : customerName,
    customerPhone: sanitizeString(customer.phone, ""),
    customerEmail: sanitizeString(customer.email, ""),
    customerAddress: sanitizeString(customer.address, ""),
    tradeType: sanitizeString(job?.tradeType, "general"),
    laborRate: toEditableNumber(job?.laborRate),
    scheduledFor: normalizeScheduleDateValue(job?.scheduledFor),
    assignedTo: sanitizeString(job?.assignedTo, ""),
    status: sanitizeString(job?.status, "draft"),
    summary: sanitizeString(job?.summary, ""),
    recommendedFollowUp: sanitizeString(job?.recommendedFollowUp, ""),
    customerMessage: sanitizeString(job?.customerMessage, ""),
    lineItems: normalizeLineItemsForForm(job?.lineItems)
  };
}

function applyVoiceEditInstructions(job, transcript) {
  const source = job && typeof job === "object" ? job : {};
  const normalizedTranscript = sanitizeString(transcript, "");
  if (!normalizedTranscript) {
    return {
      ...source,
      customer: {
        ...(source.customer || {})
      },
      lineItems: normalizeLineItemsForSave(source.lineItems)
    };
  }

  const lowerTranscript = normalizedTranscript.replace(/\s+/g, " ").trim();
  const nextJob = {
    ...source,
    customer: {
      ...(source.customer || {})
    },
    lineItems: normalizeLineItemsForSave(source.lineItems)
  };

  applyStringCommand(
    lowerTranscript,
    /(?:change|set|update)\s+(?:the\s+)?labor rate(?:\s+to|\s*[:=])?\s+\$?([0-9]+(?:\.[0-9]+)?)/i,
    (value) => {
      nextJob.laborRate = parseNonNegativeMoney(value, parseNonNegativeMoney(nextJob.laborRate, 0));
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:customer name|customer|name|client name)\s+(?:is|to|=|:)\s+([^.;]+)/i,
    (value) => {
      nextJob.customer.name = sanitizeString(value, PLACEHOLDER_CUSTOMER_NAME);
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:phone number|phone|contact number)\s+(?:is|to|=|:)\s+([+()0-9\s.-]+)/i,
    (value) => {
      nextJob.customer.phone = sanitizeVoiceCommandValue(value);
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:email address|email)\s+(?:is|to|=|:)\s+([^\s,;]+)/i,
    (value) => {
      nextJob.customer.email = sanitizeVoiceCommandValue(value);
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:service address|site address|address)\s+(?:is|to|=|:)\s+([^.;]+)/i,
    (value) => {
      nextJob.customer.address = sanitizeString(value, "");
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:summary|scope(?: notes)?|job scope)\s+(?:is|to|=|:)\s+([^.;]+)/i,
    (value) => {
      nextJob.summary = sanitizeString(value, "");
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:follow[- ]?up(?: notes?)?|recommended follow[- ]?up)\s+(?:is|to|=|:)\s+([^.;]+)/i,
    (value) => {
      nextJob.recommendedFollowUp = sanitizeString(value, "");
    }
  );

  applyStringCommand(
    lowerTranscript,
    /(?:customer message|message to customer)\s+(?:is|to|=|:)\s+([^.;]+)/i,
    (value) => {
      nextJob.customerMessage = sanitizeString(value, "");
    }
  );

  applyStringCommand(
    lowerTranscript,
    // Word-boundary connectors are required: a bare `to` alternative used to
    // swallow the leading letters of "today"/"tomorrow" (capture became
    // "day"/"morrow"), normalize returned "", and existing schedules were wiped.
    /(?:schedule(?:d)?(?:\s+for|\s+on)?|dispatch(?:ed)?(?:\s+for|\s+to)?)(?:\s+and)?\s*(?:\bis\b|\bto\b|\bfor\b|\bon\b|=|:)?\s*([^.;]+)/i,
    (value) => {
      const scheduledFor = normalizeScheduleDateValue(value);
      // Only apply when the spoken date actually parses — never clear an
      // existing schedule because the voice phrase was ambiguous.
      if (scheduledFor) {
        nextJob.scheduledFor = scheduledFor;
      }
    }
  );

  applyStringCommand(
    lowerTranscript,
    // Require "dispatch … to" so "dispatch for <date>" stays a schedule phrase
    // and does not overwrite assignedTo with the date fragment.
    /(?:assign(?:ed)? to|dispatch(?:ed)?\s+to|technician is|dispatcher is|crew is)\s+(?:is|to|=|:)?\s*([^.;]+)/i,
    (value) => {
      const assignedTo = sanitizeString(value, "");
      if (assignedTo) {
        nextJob.assignedTo = assignedTo;
      }
    }
  );

  applyVoiceLineItemCommand(lowerTranscript, nextJob);

  return nextJob;
}

function buildEditableJobUpdate(job, form) {
  const source = form && typeof form === "object" ? form : createEditableJobForm(job);
  const lineItems = normalizeLineItemsForSave(source.lineItems);

  return {
    ...(job || {}),
    customer: {
      ...(job?.customer || {}),
      name: sanitizeString(source.customerName, PLACEHOLDER_CUSTOMER_NAME),
      phone: sanitizeString(source.customerPhone, ""),
      email: sanitizeString(source.customerEmail, ""),
      address: sanitizeString(source.customerAddress, "")
    },
    tradeType: sanitizeString(source.tradeType, sanitizeString(job?.tradeType, "general")),
    laborRate: parseNonNegativeMoney(source.laborRate, parseNonNegativeMoney(job?.laborRate, 0)),
    scheduledFor: normalizeScheduleDateValue(source.scheduledFor),
    assignedTo: sanitizeString(source.assignedTo, ""),
    status: sanitizeString(source.status, sanitizeString(job?.status, "draft")),
    summary: sanitizeString(source.summary, ""),
    recommendedFollowUp: sanitizeString(source.recommendedFollowUp, ""),
    customerMessage: sanitizeString(source.customerMessage, ""),
    lineItems
  };
}

function canSendEstimate(job) {
  const status = sanitizeString(job?.status, "");
  return status === "ready_for_review" || isJobSendRetryable(job);
}

function isEstimateRevisionCandidate(job) {
  const status = sanitizeString(job?.status, "");
  return status === "customer_signed_off" || (status === "approved" && hasSuccessfulDelivery(job));
}

function prepareEstimateRevision(job) {
  if (!isEstimateRevisionCandidate(job)) {
    return job;
  }

  return {
    ...(job || {}),
    status: "ready_for_review",
    delivery: null,
    customerSignOff: null
  };
}

function hasSuccessfulDelivery(job) {
  return sanitizeString(job?.delivery?.status, "").toLowerCase() === "sent";
}

function isJobSendRetryable(job) {
  const status = sanitizeString(job?.status, "");
  return status === "approved" && !hasSuccessfulDelivery(job);
}

function appendVoiceTranscriptToScopeNotes(currentNotes, transcript) {
  const current = sanitizeString(currentNotes, "");
  const next = sanitizeString(transcript, "");
  if (!next) {
    return current;
  }

  return current ? `${current}\n${next}` : next;
}

function isPlaceholderCustomerName(value) {
  return sanitizeString(value, "").toLowerCase() === PLACEHOLDER_CUSTOMER_NAME.toLowerCase();
}

function hasEstimateRevisionChanges(beforeJob, afterJob) {
  return summarizeVoiceEditChanges(beforeJob, afterJob).length > 0;
}

function summarizeVoiceEditChanges(beforeJob, afterJob) {
  const before = beforeJob && typeof beforeJob === "object" ? beforeJob : {};
  const after = afterJob && typeof afterJob === "object" ? afterJob : {};
  const beforeCustomer = before.customer && typeof before.customer === "object" ? before.customer : {};
  const afterCustomer = after.customer && typeof after.customer === "object" ? after.customer : {};
  const changes = [];

  appendChangeSummary(changes, beforeCustomer.name, afterCustomer.name, "customer.name", "Customer name");
  appendChangeSummary(changes, beforeCustomer.phone, afterCustomer.phone, "customer.phone", "Phone number");
  appendChangeSummary(changes, beforeCustomer.email, afterCustomer.email, "customer.email", "Email address");
  appendChangeSummary(changes, beforeCustomer.address, afterCustomer.address, "customer.address", "Job location");
  appendChangeSummary(changes, before.tradeType, after.tradeType, "tradeType", "Trade type");
  appendChangeSummary(changes, before.laborRate, after.laborRate, "laborRate", "Labor rate");
  appendChangeSummary(
    changes,
    before.scheduledFor,
    after.scheduledFor,
    "scheduledFor",
    "Scheduled date"
  );
  appendChangeSummary(changes, before.assignedTo, after.assignedTo, "assignedTo", "Assigned to");
  appendChangeSummary(changes, before.summary, after.summary, "summary", "Scope summary");
  appendChangeSummary(
    changes,
    before.recommendedFollowUp,
    after.recommendedFollowUp,
    "recommendedFollowUp",
    "Follow-up notes"
  );
  appendChangeSummary(changes, before.customerMessage, after.customerMessage, "customerMessage", "Customer message");

  const beforeLineItems = JSON.stringify(normalizeLineItemsForSave(before.lineItems));
  const afterLineItems = JSON.stringify(normalizeLineItemsForSave(after.lineItems));
  if (beforeLineItems !== afterLineItems) {
    changes.push({
      key: "lineItems",
      label: "Estimate items"
    });
  }

  return changes;
}

function normalizeLineItemsForForm(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return [createEmptyLineItemForm()];
  }

  return items.map((item) => ({
    description: sanitizeString(item?.description, ""),
    quantity: toEditableNumber(item?.quantity),
    unitPrice: toEditableNumber(item?.unitPrice)
  }));
}

function normalizeLineItemsForSave(items) {
  if (!Array.isArray(items)) {
    return [];
  }

  const normalized = [];
  for (const item of items) {
    const description = sanitizeString(item?.description, "");
    const quantityText = sanitizeNumericFieldInput(item?.quantity);
    const unitPriceText = sanitizeNumericFieldInput(item?.unitPrice);
    if (!description && !quantityText && !unitPriceText) {
      continue;
    }

    const quantity = parsePositiveQuantity(quantityText, 1);
    const unitPrice = parseNonNegativeMoney(unitPriceText, 0);
    normalized.push({
      description: description || "Labor",
      quantity,
      unitPrice,
      total: roundMoney(quantity * unitPrice)
    });
  }

  return normalized;
}

function createEmptyLineItemForm() {
  return {
    description: "",
    quantity: "1",
    unitPrice: "0"
  };
}

function toEditableNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return "";
  }
  return String(Math.round(number * 100) / 100);
}

function sanitizeNumericFieldInput(value) {
  // `sanitizeString`'s fallback-on-non-string contract silently turns numeric
  // job fields (as stored by the backend) into "", which then falls through
  // to the parse fallback below and zeroes out real money. Numbers must be
  // stringified before going through it; only genuinely missing/invalid
  // values should hit the fallback.
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return sanitizeString(value, "");
}

function parsePositiveQuantity(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return Math.round(parsed * 100) / 100;
}

function parseNonNegativeMoney(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }

  return roundMoney(parsed);
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function appendChangeSummary(changes, beforeValue, afterValue, key, label) {
  const before = normalizeComparableField(beforeValue);
  const after = normalizeComparableField(afterValue);
  if (before === after) {
    return;
  }

  changes.push({
    key,
    label
  });
}

function normalizeComparableField(value) {
  if (value === null || value === undefined) {
    return "";
  }

  if (typeof value === "number") {
    return String(roundMoney(value));
  }

  return sanitizeString(value, "").trim().toLowerCase();
}

function applyStringCommand(transcript, pattern, apply) {
  const match = transcript.match(pattern);
  if (!match) {
    return;
  }

  apply(match[1]);
}

function sanitizeVoiceCommandValue(value) {
  return sanitizeString(value, "").replace(/[.,;]+$/g, "");
}

function sanitizeLineItemDescription(value) {
  return sanitizeString(value, "").replace(/[.,;]+$/g, "");
}

function applyVoiceLineItemCommand(transcript, job) {
  const currentLaborRate = parseNonNegativeMoney(job?.laborRate, 0);
  const quantityCommand = transcript.match(
    /(?:add|append|include)\s+((?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|[0-9]+(?:\.[0-9]+)?)(?:\s+(?:and a half|half))?)\s+(?:hour|hours|hr|hrs|item|items|unit|units)\s+of\s+(.+?)(?:\s+(?:for|at|priced at|costing)\s+\$?([0-9]+(?:\.[0-9]+)?))?(?:[.;]|$)/i
  );
  if (quantityCommand) {
    const description = sanitizeLineItemDescription(quantityCommand[2]);
    const quantity = parseVoiceQuantity(quantityCommand[1], 1);
    const unitPrice = parseNonNegativeMoney(quantityCommand[3], currentLaborRate);
    appendVoiceLineItem(job, {
      description,
      quantity,
      unitPrice
    });
    return;
  }

  const pricedCommand = transcript.match(
    /(?:add|append|include)\s+(?:a\s+)?(?:line item\s+)?(.+?)\s+(?:for|at|priced at|costing)\s+\$?([0-9]+(?:\.[0-9]+)?)(?:\s*(?:x|times|for)\s*([0-9]+(?:\.[0-9]+)?))?(?:[.;]|$)/i
  );
  if (!pricedCommand) {
    return;
  }

  const description = sanitizeLineItemDescription(pricedCommand[1]);
  const unitPrice = parseNonNegativeMoney(pricedCommand[2], currentLaborRate);
  const quantity = parsePositiveQuantity(pricedCommand[3] || "1", 1);
  appendVoiceLineItem(job, {
    description,
    quantity,
    unitPrice
  });
}

function appendVoiceLineItem(job, { description, quantity, unitPrice }) {
  const currentItems = normalizeLineItemsForSave(job?.lineItems);
  const normalizedDescription = sanitizeLineItemDescription(description);
  if (!normalizedDescription) {
    return currentItems;
  }

  const safeQuantity = parsePositiveQuantity(quantity, 1);
  const safeUnitPrice = parseNonNegativeMoney(unitPrice, 0);
  const nextItems = [...currentItems];
  nextItems.push({
    description: normalizedDescription,
    quantity: safeQuantity,
    unitPrice: safeUnitPrice,
    total: roundMoney(safeQuantity * safeUnitPrice)
  });
  job.lineItems = nextItems;
  return nextItems;
}

function parseVoiceQuantity(value, fallback) {
  const normalized = sanitizeString(value, "").toLowerCase().trim();
  if (!normalized) {
    return fallback;
  }

  const numeric = Number(normalized);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.round(numeric * 100) / 100;
  }

  if (normalized === "half") {
    return 0.5;
  }

  const halfMatch = normalized.match(/^(.+?)\s+and a half$/);
  if (halfMatch) {
    const whole = parseVoiceNumberWord(halfMatch[1], NaN);
    if (Number.isFinite(whole)) {
      return whole + 0.5;
    }
  }

  const wordValue = parseVoiceNumberWord(normalized, NaN);
  if (Number.isFinite(wordValue) && wordValue > 0) {
    return wordValue;
  }

  return fallback;
}

function parseVoiceNumberWord(value, fallback) {
  const normalized = sanitizeString(value, "").toLowerCase().replace(/-/g, " ").trim();
  if (!normalized) {
    return fallback;
  }

  const exactMap = {
    zero: 0,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
    thirty: 30,
    forty: 40,
    fifty: 50,
    sixty: 60,
    seventy: 70,
    eighty: 80,
    ninety: 90,
    hundred: 100
  };

  if (Object.prototype.hasOwnProperty.call(exactMap, normalized)) {
    return exactMap[normalized];
  }

  const parts = normalized.split(/\s+/).filter(Boolean);
  if (parts.length === 2 && Object.prototype.hasOwnProperty.call(exactMap, parts[0]) && Object.prototype.hasOwnProperty.call(exactMap, parts[1])) {
    const tens = exactMap[parts[0]];
    const ones = exactMap[parts[1]];
    if (tens >= 20 && tens < 100 && ones >= 0 && ones < 10) {
      return tens + ones;
    }
  }

  return fallback;
}
