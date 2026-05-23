import { createLineItem } from "./domain.js";

const numberWords = new Map([
  ["one", 1],
  ["two", 2],
  ["three", 3],
  ["four", 4],
  ["five", 5],
  ["six", 6],
  ["seven", 7],
  ["eight", 8],
  ["nine", 9],
  ["ten", 10],
  ["eighty-five", 85],
  ["eighty five", 85]
]);

const NO_FOLLOW_UP = "No follow-up needed.";
const EXTRACTION_REQUIRED_FIELDS = [
  "summary",
  "lineItems",
  "recommendedFollowUp",
  "customerMessage"
];
const EXTRACTION_OPTIONAL_FIELDS = ["total", "customer"];
const CUSTOMER_OPTIONAL_FIELDS = ["name", "phone", "address", "email"];
const LINE_ITEM_REQUIRED_FIELDS = ["description", "quantity", "unitPrice"];
const LINE_ITEM_OPTIONAL_FIELDS = ["total"];

export class MockTranscriptionAdapter {
  async transcribe({ transcript }) {
    await wait(250);
    return transcript.trim();
  }
}

export class ProviderReadyTranscriptionAdapter {
  constructor({ provider } = {}) {
    this.provider = provider;
    this.fallback = new MockTranscriptionAdapter();
  }

  async transcribe({ transcript }) {
    const rawTranscript = coerceString(transcript);
    const providerResult = await callTranscriptionProvider(this.provider, { transcript: rawTranscript });
    const validation = validateTranscriptionOutput(providerResult);
    if (validation.ok) {
      return validation.value;
    }
    return this.fallback.transcribe({ transcript: rawTranscript });
  }
}

export class HeuristicAIExtractionAdapter {
  async extract({ job, transcript }) {
    await wait(350);

    const laborHours = extractLaborHours(transcript);
    const partsCost = extractPartsCost(transcript);
    const workSummary = summarizeWork(transcript);
    const followUp = extractFollowUp(transcript);
    const lineItems = [
      createLineItem({
        description: `Labor - ${job.tradeType.toLowerCase()} service`,
        quantity: laborHours,
        unitPrice: job.laborRate
      })
    ];

    if (partsCost > 0) {
      lineItems.push(
        createLineItem({
          description: "Parts and materials",
          quantity: 1,
          unitPrice: partsCost
        })
      );
    }

    const total = lineItems.reduce((sum, item) => sum + item.total, 0);

    return {
      summary: workSummary,
      lineItems,
      recommendedFollowUp: followUp,
      customerMessage: buildCustomerMessage({
        customerName: job.customer.name,
        summary: workSummary,
        followUp,
        total
      })
    };
  }
}

export class ProviderReadyStructuredExtractionAdapter {
  constructor({ provider, fallbackAdapter } = {}) {
    this.provider = provider;
    this.fallbackAdapter = fallbackAdapter || new HeuristicAIExtractionAdapter();
  }

  async extract({ job, transcript }) {
    const fallbackDraft = () => this.fallbackAdapter.extract({ job, transcript });
    const providerResult = await callStructuredExtractionProvider(this.provider, { job, transcript });

    if (providerResult === undefined) {
      return fallbackDraft();
    }

    try {
      return validateAndNormalizeStructuredExtraction(providerResult);
    } catch {
      return fallbackDraft();
    }
  }
}

export class HtmlDocumentAdapter {
  formatCurrency(value) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0
    }).format(value);
  }
}

export function validateTranscriptionOutput(payload) {
  if (typeof payload === "string") {
    const clean = payload.trim();
    if (clean) {
      return { ok: true, value: clean };
    }
    return { ok: false, reason: "Transcription string is empty." };
  }

  if (isObject(payload)) {
    const transcript = typeof payload.transcript === "string"
      ? payload.transcript
      : payload.text;
    if (typeof transcript === "string" && transcript.trim()) {
      return { ok: true, value: transcript.trim() };
    }
  }

  return { ok: false, reason: "Transcription output did not match expected schema." };
}

export function validateAndNormalizeStructuredExtraction(payload) {
  const parsedPayload = parseStructuredExtractionPayload(payload);
  const requiredFields = new Set(EXTRACTION_REQUIRED_FIELDS);
  const allowedFields = new Set([...EXTRACTION_REQUIRED_FIELDS, ...EXTRACTION_OPTIONAL_FIELDS]);

  for (const key of Object.keys(parsedPayload)) {
    if (!allowedFields.has(key)) {
      throw new Error(`Unexpected extraction field: ${key}`);
    }
  }

  for (const key of requiredFields) {
    if (!(key in parsedPayload)) {
      throw new Error(`Missing extraction field: ${key}`);
    }
  }

  const summary = normalizeTextField(parsedPayload.summary, "summary");
  const recommendedFollowUp = normalizeTextField(parsedPayload.recommendedFollowUp, "recommendedFollowUp", {
    allowEmpty: true,
    emptyFallback: NO_FOLLOW_UP
  });
  const customerMessage = normalizeTextField(parsedPayload.customerMessage, "customerMessage");
  const lineItems = normalizeLineItems(parsedPayload.lineItems);
  const customer = normalizeExtractedCustomer(parsedPayload.customer);

  if ("total" in parsedPayload) {
    coerceFiniteNumber(parsedPayload.total, "total");
  }

  return {
    summary,
    lineItems,
    recommendedFollowUp,
    customerMessage,
    ...(customer ? { customer } : {})
  };
}

export function parseStructuredExtractionPayload(payload) {
  if (typeof payload === "string") {
    try {
      const parsed = JSON.parse(payload);
      if (!isObject(parsed)) {
        throw new Error("Extraction payload JSON must be an object.");
      }
      return parsed;
    } catch (error) {
      throw new Error(`Invalid structured extraction JSON: ${error.message}`);
    }
  }

  if (!isObject(payload)) {
    throw new Error("Structured extraction payload must be an object.");
  }

  return payload;
}

export function normalizeExtractedCustomer(customer) {
  if (customer === undefined || customer === null) {
    return null;
  }

  if (!isObject(customer)) {
    throw new Error("customer must be an object.");
  }

  const allowedFields = new Set(CUSTOMER_OPTIONAL_FIELDS);
  for (const key of Object.keys(customer)) {
    if (!allowedFields.has(key)) {
      throw new Error(`Unexpected customer field: ${key}`);
    }
  }

  const normalized = {};
  for (const field of CUSTOMER_OPTIONAL_FIELDS) {
    if (!(field in customer)) {
      continue;
    }

    const value = normalizeOptionalTextField(customer[field], `customer.${field}`);
    if (value) {
      normalized[field] = value;
    }
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
}

export function normalizeLineItems(lineItems) {
  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    throw new Error("lineItems must be a non-empty array.");
  }

  return lineItems.map((item, index) => normalizeLineItem(item, index));
}

function normalizeLineItem(item, index) {
  if (!isObject(item)) {
    throw new Error(`lineItems[${index}] must be an object.`);
  }

  const requiredFields = new Set(LINE_ITEM_REQUIRED_FIELDS);
  const allowedFields = new Set([...LINE_ITEM_REQUIRED_FIELDS, ...LINE_ITEM_OPTIONAL_FIELDS]);

  for (const key of Object.keys(item)) {
    if (!allowedFields.has(key)) {
      throw new Error(`Unexpected line item field: ${key}`);
    }
  }

  for (const key of requiredFields) {
    if (!(key in item)) {
      throw new Error(`Missing line item field: ${key}`);
    }
  }

  const description = normalizeTextField(item.description, `lineItems[${index}].description`);
  const quantity = coerceFiniteNumber(item.quantity, `lineItems[${index}].quantity`);
  const unitPrice = coerceFiniteNumber(item.unitPrice, `lineItems[${index}].unitPrice`);

  if ("total" in item) {
    coerceFiniteNumber(item.total, `lineItems[${index}].total`);
  }

  return createLineItem({
    description,
    quantity,
    unitPrice
  });
}

async function callTranscriptionProvider(provider, input) {
  if (!provider) {
    return undefined;
  }

  try {
    if (typeof provider === "function") {
      return await provider(input);
    }

    if (typeof provider.transcribe === "function") {
      return await provider.transcribe(input);
    }
  } catch {
    return undefined;
  }

  return undefined;
}

async function callStructuredExtractionProvider(provider, input) {
  if (!provider) {
    return undefined;
  }

  try {
    if (typeof provider === "function") {
      return await provider(input);
    }

    if (typeof provider.extract === "function") {
      return await provider.extract(input);
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function normalizeTextField(value, fieldName, { allowEmpty = false, emptyFallback = "" } = {}) {
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be a string.`);
  }

  const normalized = value.trim();
  if (!normalized && !allowEmpty) {
    throw new Error(`${fieldName} cannot be empty.`);
  }

  if (!normalized) {
    return emptyFallback;
  }

  return normalized;
}

function normalizeOptionalTextField(value, fieldName) {
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be a string.`);
  }

  return value.trim();
}

function coerceFiniteNumber(value, fieldName) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const sanitized = value.replace(/\$/g, "").replace(/,/g, "").trim();
    const parsed = Number(sanitized);
    if (sanitized && Number.isFinite(parsed)) {
      return parsed;
    }
  }

  throw new Error(`${fieldName} must be a finite number.`);
}

function coerceString(value) {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return "";
  }
  return String(value);
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function extractLaborHours(transcript) {
  const lower = transcript.toLowerCase();
  const numericMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:hour|hr)/);
  if (numericMatch) return Number(numericMatch[1]);

  for (const [word, value] of numberWordsBySpecificity()) {
    if (lower.includes(`${word} hour`) || lower.includes(`${word} hours`)) {
      return value;
    }
  }

  return 1;
}

function extractPartsCost(transcript) {
  const lower = transcript.toLowerCase();
  const moneyMatch = lower.match(/parts (?:were|cost|came to)?\s*\$?(\d+)/);
  if (moneyMatch) return Number(moneyMatch[1]);

  for (const [word, value] of numberWordsBySpecificity()) {
    const escapedWord = word.replace(" ", "\\s+");
    const partsPattern = new RegExp(`parts\\s+(?:were|cost)\\s+${escapedWord}(?:\\s|\\.|$)`);
    if (partsPattern.test(lower)) {
      return value;
    }
  }

  return 0;
}

function summarizeWork(transcript) {
  const firstSentence = transcript.split(/[.!?]/).map((part) => part.trim()).find(Boolean);
  if (!firstSentence) return "Completed the requested field service work.";
  return sentenceCase(firstSentence);
}

function extractFollowUp(transcript) {
  const match = transcript.match(/recommend(?:ed)?\s+([^.!?]+)/i);
  if (!match) return NO_FOLLOW_UP;
  return sentenceCase(match[1].trim());
}

function buildCustomerMessage({ customerName, summary, followUp, total }) {
  const firstName = customerName.split(" ")[0] || "there";
  const totalText = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(total);
  const followUpText = followUp === NO_FOLLOW_UP ? "" : ` I also recommend: ${followUp.toLowerCase()}.`;
  return `Hi ${firstName}, the job is complete. ${summary}. Total comes to ${totalText}.${followUpText}`;
}

function sentenceCase(value) {
  const trimmed = value.trim().replace(/\.$/, "");
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function numberWordsBySpecificity() {
  return Array.from(numberWords.entries()).sort((a, b) => b[0].length - a[0].length);
}
