import { sanitizeString } from "./utils/sanitize.js";

// Origins this page is allowed to send the approval token / customer data to
// via the `?api=` override. Without this allowlist, a link like
// `https://www.tradeflow-llc.com/signoff?token=...&api=https://attacker.example/x`
// rendered the genuine, correctly-branded page on the genuine domain and
// handed the approval token to the attacker -- a link-only attack (no XSS
// needed) that could be pasted straight into a text message.
const DEFAULT_API_PATH = "/api/customer-signoffs";
const TRUSTED_API_ORIGINS = new Set([
  new URL(window.location.href).origin,
  "https://api.tradeflow-llc.com"
]);

const REQUIRED_ELEMENT_IDS = [
  "approvalForm",
  "approveButton",
  "errorBanner",
  "lineItems",
  "loadingState",
  "noteInput",
  "statusBanner",
  "successState",
  "successText",
  "summaryText",
  "totalText"
];

const OPTIONAL_ELEMENT_IDS = ["orgName"];

/** @type {Record<string, HTMLElement | null>} */
let elements = {};

const state = {
  apiUrl: null,
  token: "",
  estimate: null
};

function bindUi() {
  elements = {
    approvalForm: document.getElementById("approvalForm"),
    approveButton: document.getElementById("approveButton"),
    errorBanner: document.getElementById("errorBanner"),
    lineItems: document.getElementById("lineItems"),
    loadingState: document.getElementById("loadingState"),
    noteInput: document.getElementById("noteInput"),
    orgName: document.getElementById("orgName"),
    statusBanner: document.getElementById("statusBanner"),
    successState: document.getElementById("successState"),
    successText: document.getElementById("successText"),
    summaryText: document.getElementById("summaryText"),
    totalText: document.getElementById("totalText")
  };

  const missing = REQUIRED_ELEMENT_IDS.filter((id) => !elements[id]);
  if (missing.length > 0) {
    showBindFailure(`Sign-off page is missing required elements: ${missing.join(", ")}.`);
    return;
  }

  for (const id of OPTIONAL_ELEMENT_IDS) {
    if (!elements[id]) {
      elements[id] = null;
    }
  }

  elements.approvalForm.addEventListener("submit", handleApproveSubmit);
  void bootstrap();
}

function showBindFailure(message) {
  const text = sanitizeString(message) || "Sign-off page failed to initialize.";
  if (elements.errorBanner) {
    elements.errorBanner.textContent = text;
    elements.errorBanner.classList.remove("hidden");
    return;
  }

  const banner = document.createElement("p");
  banner.setAttribute("role", "alert");
  banner.textContent = text;
  document.body.prepend(banner);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bindUi);
} else {
  bindUi();
}

async function bootstrap() {
  const params = new URLSearchParams(window.location.search);
  const token = sanitizeString(params.get("token"));
  const rawApi = sanitizeString(params.get("api"));

  if (!token) {
    showLoading(false);
    showError("Missing token query parameter.");
    return;
  }

  try {
    state.token = token;
    state.apiUrl = resolveApiUrl(rawApi || DEFAULT_API_PATH);
    setBusy(false);
    showLoading(true);

    const payload = await fetchJson(buildRequestUrl(state.apiUrl, state.token), {
      method: "GET"
    });
    const estimate = normalizeEstimatePayload(payload);
    state.estimate = estimate;

    renderEstimate(estimate);
    showLoading(false);
    showError("");

    const loadState = resolveLoadState(estimate.signOff);
    if (loadState.message) {
      showStatus(loadState.message, loadState.tone);
    }

    if (estimate.signOff?.status === "signed_off") {
      showSuccess(buildApprovalSuccessText(estimate.signOff, ""));
      hideForm();
      return;
    }

    if (estimate.signOff?.status === "expired") {
      hideForm();
      return;
    }

    showForm();
  } catch (error) {
    showLoading(false);
    hideForm();
    showError(resolveErrorMessage(error));
  }
}

async function handleApproveSubmit(event) {
  event.preventDefault();

  if (!state.apiUrl || !state.token || !state.estimate) {
    return;
  }

  setBusy(true);
  showError("");

  try {
    const note = sanitizeString(elements.noteInput.value);
    const body = {
      approved: true
    };

    if (note) {
      body.approvalNote = note;
      body.note = note;
    }

    const payload = await fetchJson(buildRequestUrl(state.apiUrl, state.token), {
      method: "POST",
      body
    });
    const approval = normalizeApprovalPayload(payload, state.estimate, note);

    renderEstimate(approval.estimate);
    showStatus("Estimate approved.", "good");
    showSuccess(buildApprovalSuccessText(approval.signOff, note));
    hideForm();
  } catch (error) {
    showError(resolveErrorMessage(error));
  } finally {
    setBusy(false);
  }
}

function renderEstimate(estimate) {
  const summaryText = sanitizeString(estimate.summary) || "No summary was provided.";
  elements.summaryText.textContent = summaryText;
  renderOrgContext(estimate.orgDisplayName);

  const items = Array.isArray(estimate.lineItems) ? estimate.lineItems : [];
  elements.lineItems.replaceChildren();

  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-lines";
    empty.textContent = "No line items were included with this estimate. The total below still applies.";
    elements.lineItems.appendChild(empty);
  } else {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      fragment.appendChild(createLineItemNode(item, estimate.currency));
    }
    elements.lineItems.appendChild(fragment);
  }

  elements.totalText.textContent = formatCurrency(estimate.total, estimate.currency);
}

function renderOrgContext(orgDisplayName) {
  if (!elements.orgName) {
    return;
  }

  const name = sanitizeString(orgDisplayName);
  elements.orgName.textContent = name
    ? `Estimate from ${name}`
    : "Estimate from your contractor";
}

function createLineItemNode(item, currency) {
  const row = document.createElement("div");
  row.className = "line-item";

  const content = document.createElement("div");
  const title = document.createElement("div");
  title.className = "line-title";
  title.textContent = sanitizeString(item?.description) || "Line item";

  const metaText = formatLineItemMeta(item, currency);
  content.appendChild(title);
  if (metaText) {
    const meta = document.createElement("div");
    meta.className = "line-meta";
    meta.textContent = metaText;
    content.appendChild(meta);
  }

  const total = document.createElement("div");
  total.className = "line-total";
  total.textContent = formatCurrency(item?.total, currency);

  row.append(content, total);
  return row;
}

function formatLineItemMeta(item, currency) {
  const quantity = toFiniteNumber(item?.quantity);
  const unitPrice = toFiniteNumber(item?.unitPrice);

  if (Number.isFinite(quantity) && Number.isFinite(unitPrice)) {
    return `${formatQuantity(quantity)} x ${formatCurrency(unitPrice, currency)}`;
  }

  if (Number.isFinite(quantity)) {
    return `Qty ${formatQuantity(quantity)}`;
  }

  if (Number.isFinite(unitPrice)) {
    return formatCurrency(unitPrice, currency);
  }

  return "";
}

function formatQuantity(value) {
  if (!Number.isFinite(value)) {
    return "";
  }

  if (Number.isInteger(value)) {
    return String(value);
  }

  return String(Math.round(value * 100) / 100);
}

function buildApprovalSuccessText(signOff, note) {
  const parts = ["Approval recorded."];

  if (signOff?.signedOffAt) {
    parts.push(`Signed off ${signOff.signedOffAt}.`);
  }

  if (note) {
    parts.push("Your note was included.");
  }

  return parts.join(" ");
}

function normalizeEstimatePayload(payload) {
  const source = firstObject(payload?.estimate, payload?.job?.estimate, payload?.job, payload);
  const lineItems = normalizeLineItems(
    firstArray(source?.lineItems, payload?.lineItems, payload?.job?.lineItems)
  );
  const currency = normalizeCurrency(
    firstText(source?.currency, source?.currencyCode, payload?.currency, payload?.currencyCode)
  );
  const total = resolveEstimateTotal(source, payload, lineItems);
  const signOffSource = firstObject(
    payload?.customerSignOff,
    payload?.signOff,
    source?.customerSignOff,
    payload?.job?.customerSignOff,
    looksLikeCustomerSignOffRecord(payload) ? payload : null
  );

  return {
    summary: firstText(source?.summary, payload?.summary, payload?.job?.summary),
    lineItems,
    currency,
    total,
    orgDisplayName: firstText(
      payload?.orgDisplayName,
      payload?.organizationName,
      payload?.orgName,
      payload?.organization?.name,
      payload?.org?.name,
      payload?.job?.orgDisplayName,
      payload?.job?.organizationName,
      payload?.job?.orgName
    ),
    signOff: normalizeCustomerSignOff(signOffSource)
  };
}

function normalizeApprovalPayload(payload, previousEstimate, note) {
  const estimate = normalizeEstimatePayload(payload);
  const nextEstimate = {
    ...previousEstimate,
    ...estimate,
    summary: estimate.summary || previousEstimate.summary,
    lineItems: estimate.lineItems.length > 0 ? estimate.lineItems : previousEstimate.lineItems,
    currency: estimate.currency || previousEstimate.currency,
    total: Number.isFinite(estimate.total) ? estimate.total : previousEstimate.total,
    orgDisplayName: estimate.orgDisplayName || previousEstimate.orgDisplayName,
    signOff: estimate.signOff || previousEstimate.signOff
  };

  if (nextEstimate.signOff && !nextEstimate.signOff.note && note) {
    nextEstimate.signOff = {
      ...nextEstimate.signOff,
      note
    };
  }

  return {
    estimate: nextEstimate,
    signOff: nextEstimate.signOff
  };
}

function normalizeCustomerSignOff(value) {
  if (!isObject(value)) {
    return null;
  }

  const status = normalizeSignOffStatus(value.status || value.state);
  const note = sanitizeString(
    value.note
    || value.customerNote
    || value.message
    || value.customerMessage
    || value.approvalNote
  );
  const createdAt = formatTimestamp(value.createdAt || value.requestedAt || value.sentAt);
  const viewedAt = formatTimestamp(value.viewedAt || value.viewed_at);
  const signedOffAt = formatTimestamp(
    value.signedOffAt
    || value.signed_off_at
    || value.approvedAt
    || value.approved_at
  );
  const expiredAt = formatTimestamp(value.expiredAt || value.expired_at);
  const updatedAt = formatTimestamp(value.updatedAt || value.updated_at);
  const expiresAt = formatTimestamp(value.expiresAt || value.expires_at);

  if (!status && !note && !createdAt && !viewedAt && !signedOffAt && !expiredAt && !updatedAt && !expiresAt) {
    return null;
  }

  return {
    status: status || "pending",
    statusLabel: toReadableSignOffStatus(status || "pending"),
    note,
    createdAt,
    viewedAt,
    signedOffAt,
    expiredAt,
    updatedAt,
    expiresAt
  };
}

function resolveLoadState(signOff) {
  const status = sanitizeString(signOff?.status);

  switch (status) {
    case "signed_off":
      return {
        tone: "good",
        message: "This estimate has already been approved."
      };
    case "expired":
      return {
        tone: "warn",
        message: "This approval link has expired."
      };
    case "viewed":
      return {
        tone: "neutral",
        message: "Approval status: Viewed."
      };
    case "pending":
      return {
        tone: "neutral",
        message: "Approval status: Pending."
      };
    default:
      return {
        tone: "neutral",
        message: "Ready for approval."
      };
  }
}

function normalizeSignOffStatus(value) {
  const normalized = sanitizeString(value).toLowerCase().replace(/-/g, "_");

  switch (normalized) {
    case "pending":
    case "viewed":
    case "signed_off":
    case "expired":
      return normalized;
    case "approved":
    case "accepted":
    case "completed":
    case "complete":
      return "signed_off";
    default:
      return normalized;
  }
}

function toReadableSignOffStatus(status) {
  switch (status) {
    case "pending":
      return "Pending";
    case "viewed":
      return "Viewed";
    case "signed_off":
      return "Signed off";
    case "expired":
      return "Expired";
    default:
      return "Unknown";
  }
}

function normalizeLineItems(items) {
  if (!Array.isArray(items)) {
    return [];
  }

  const normalized = [];
  for (const item of items) {
    if (!isObject(item)) {
      continue;
    }

    const description = sanitizeString(item.description);
    const quantity = toFiniteNumber(item.quantity);
    const unitPrice = toFiniteNumber(item.unitPrice);
    const explicitTotal = toFiniteNumber(item.total);
    const computedTotal = Number.isFinite(explicitTotal)
      ? explicitTotal
      : Number.isFinite(quantity) && Number.isFinite(unitPrice)
        ? quantity * unitPrice
        : NaN;

    if (!description && !Number.isFinite(quantity) && !Number.isFinite(unitPrice) && !Number.isFinite(computedTotal)) {
      continue;
    }

    normalized.push({
      description: description || "Line item",
      quantity,
      unitPrice,
      total: computedTotal
    });
  }

  return normalized;
}

function resolveEstimateTotal(source, payload, lineItems) {
  const explicitTotal = firstFiniteNumber(
    source?.total,
    source?.estimateTotal,
    payload?.total,
    payload?.estimateTotal,
    payload?.job?.total
  );

  if (Number.isFinite(explicitTotal)) {
    return explicitTotal;
  }

  let total = 0;
  let sawValue = false;
  for (const item of lineItems) {
    if (Number.isFinite(item.total)) {
      total += item.total;
      sawValue = true;
      continue;
    }

    if (Number.isFinite(item.quantity) && Number.isFinite(item.unitPrice)) {
      total += item.quantity * item.unitPrice;
      sawValue = true;
    }
  }

  return sawValue ? total : NaN;
}

function normalizeCurrency(value) {
  const code = sanitizeString(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "USD";
}

function formatCurrency(value, currency) {
  const amount = toFiniteNumber(value);
  if (!Number.isFinite(amount)) {
    return "-";
  }

  const code = normalizeCurrency(currency);
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

function formatTimestamp(value) {
  const source = sanitizeString(value);
  if (!source) {
    return "";
  }

  const date = new Date(source);
  if (Number.isNaN(date.getTime())) {
    return source;
  }

  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function looksLikeCustomerSignOffRecord(value) {
  if (!isObject(value)) {
    return false;
  }

  if (
    isObject(value.estimate)
    || isObject(value.job)
    || Array.isArray(value.lineItems)
    || typeof value.summary === "string"
  ) {
    return false;
  }

  return Boolean(
    value.status
    || value.state
    || value.viewedAt
    || value.viewed_at
    || value.signedOffAt
    || value.signed_off_at
    || value.approvedAt
    || value.approved_at
    || value.expiredAt
    || value.expired_at
    || value.expiresAt
    || value.expires_at
    || value.note
    || value.customerNote
    || value.message
    || value.customerMessage
  );
}

function buildRequestUrl(apiUrl, token) {
  const requestUrl = new URL(apiUrl.toString());
  requestUrl.searchParams.set("token", token);
  return requestUrl;
}

async function fetchJson(url, { method = "GET", body = undefined } = {}) {
  const response = await fetch(url.toString(), {
    method,
    headers: {
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const payload = await safeJson(response);
  if (!response.ok) {
    throw new Error(resolveResponseMessage(payload, response.status));
  }

  return payload;
}

function resolveApiUrl(rawApi) {
  const apiUrl = new URL(rawApi, window.location.href);
  apiUrl.hash = "";

  if (!TRUSTED_API_ORIGINS.has(apiUrl.origin)) {
    return new URL(DEFAULT_API_PATH, window.location.href);
  }

  return apiUrl;
}

function resolveResponseMessage(payload, status) {
  if (isObject(payload)) {
    const detail = firstText(payload.error, payload.message, payload.detail);
    if (detail) {
      return detail;
    }
  }

  return `Request failed (${status})`;
}

function resolveErrorMessage(error) {
  if (!error) {
    return "Unable to complete the request.";
  }

  const detail = sanitizeString(error.message);
  if (detail) {
    return detail;
  }

  return "Unable to complete the request.";
}

function setBusy(isBusy) {
  elements.approveButton.disabled = isBusy;
  elements.approveButton.textContent = isBusy ? "Approving..." : "Approve estimate";
}

function showLoading(isVisible) {
  elements.loadingState.classList.toggle("hidden", !isVisible);
}

function showForm() {
  elements.approvalForm.classList.remove("hidden");
}

function hideForm() {
  elements.approvalForm.classList.add("hidden");
}

function showSuccess(text) {
  const message = sanitizeString(text);
  if (message) {
    elements.successText.textContent = message;
  }
  elements.successState.classList.remove("hidden");
  elements.successState.classList.add("success-enter");
}

function showStatus(text, tone = "neutral") {
  const message = sanitizeString(text);
  elements.statusBanner.textContent = message;
  elements.statusBanner.dataset.tone = tone;
  elements.statusBanner.classList.toggle("hidden", !message);
}

function showError(text) {
  const message = sanitizeString(text);
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.toggle("hidden", !message);
}

function firstObject(...candidates) {
  for (const candidate of candidates) {
    if (isObject(candidate)) {
      return candidate;
    }
  }

  return null;
}

function firstArray(...candidates) {
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }

  return null;
}

function firstText(...candidates) {
  for (const candidate of candidates) {
    const value = sanitizeString(candidate);
    if (value) {
      return value;
    }
  }

  return "";
}

function firstFiniteNumber(...candidates) {
  for (const candidate of candidates) {
    const value = toFiniteNumber(candidate);
    if (Number.isFinite(value)) {
      return value;
    }
  }

  return NaN;
}

function toFiniteNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
