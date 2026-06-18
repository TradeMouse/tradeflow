import { sanitizeString } from "../utils/sanitize.js";

const PLACEHOLDER_CUSTOMER_NAME = "New Customer";

export {
  PLACEHOLDER_CUSTOMER_NAME,
  applyVoiceEditInstructions,
  appendVoiceTranscriptToScopeNotes,
  canSendEstimate,
  buildEditableJobUpdate,
  createEditableJobForm,
  hasSuccessfulDelivery,
  isJobSendRetryable,
  isPlaceholderCustomerName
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
    const quantityText = sanitizeString(item?.quantity, "");
    const unitPriceText = sanitizeString(item?.unitPrice, "");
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
