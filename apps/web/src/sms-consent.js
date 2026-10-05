import { sanitizeString } from "./utils/sanitize.js";

const CONSENT_STORAGE_KEY = "tradeflow.smsConsentRecords";

// Origins this page is allowed to send the customer's name/mobile/consent to
// via the `?api=` override. Without this allowlist, a link like
// `https://www.tradeflow-llc.com/sms-consent?api=https://attacker.example/x`
// rendered the genuine, correctly-branded consent form on the genuine domain
// and posted the customer's PII to the attacker -- a link-only attack (no
// XSS needed) that could be pasted straight into a text message.
//
// Static hosts (GitHub Pages campaign URL, marketing site) must never be
// treated as an API origin: POST to those hosts returns HTML 405 and the page
// surfaces "Request failed (405)". Prefer the production API unless the page
// itself is served from an origin that also hosts `/api/sms-consents`.
const DEFAULT_API_PATH = "/api/sms-consents";
const PRODUCTION_API_ORIGIN = "https://api.tradeflow-llc.com";

function pageOrigin() {
  return new URL(window.location.href).origin;
}

function isApiCapableOrigin(origin) {
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    return (
      hostname === "api.tradeflow-llc.com"
      || hostname === "localhost"
      || hostname === "127.0.0.1"
      || hostname === "::1"
      || hostname.endsWith(".test")
      || hostname.endsWith(".local")
    );
  } catch {
    return false;
  }
}

// ?api= allowlist: production API always; same-origin only when the page itself
// is already API-capable (local demo / *.test harness / api.tradeflow-llc.com).
// Never accept arbitrary .test/.local/loopback overrides on public Pages — that
// would let a crafted campaign link exfiltrate consent PII.
function isTrustedApiOverride(origin) {
  if (origin === PRODUCTION_API_ORIGIN) {
    return true;
  }

  const page = pageOrigin();
  return isApiCapableOrigin(page) && origin === page;
}

function defaultApiUrl() {
  const origin = pageOrigin();
  if (isApiCapableOrigin(origin)) {
    return new URL(DEFAULT_API_PATH, origin);
  }
  return new URL(`${PRODUCTION_API_ORIGIN}${DEFAULT_API_PATH}`);
}

const REQUIRED_ELEMENT_IDS = [
  "consentCheckbox",
  "consentForm",
  "fullName",
  "jobReference",
  "mobileNumber",
  "statusBanner",
  "submitButton",
  "successState",
  "successText"
];

/** @type {Record<string, HTMLElement | null>} */
let elements = {};

const state = {
  submitting: false,
  token: "",
  apiUrl: null,
  smsConsent: null
};

function bindUi() {
  elements = {
    consentCheckbox: document.getElementById("consentCheckbox"),
    consentForm: document.getElementById("consentForm"),
    fullName: document.getElementById("fullName"),
    jobReference: document.getElementById("jobReference"),
    mobileNumber: document.getElementById("mobileNumber"),
    statusBanner: document.getElementById("statusBanner"),
    submitButton: document.getElementById("submitButton"),
    successState: document.getElementById("successState"),
    successText: document.getElementById("successText")
  };

  const missing = REQUIRED_ELEMENT_IDS.filter((id) => !elements[id]);
  if (missing.length > 0) {
    showBindFailure(`Consent page is missing required elements: ${missing.join(", ")}.`);
    return;
  }

  elements.consentForm.addEventListener("submit", handleSubmit);
  elements.consentCheckbox.addEventListener("change", syncSubmitState);
  elements.fullName.addEventListener("input", syncSubmitState);
  elements.mobileNumber.addEventListener("input", syncSubmitState);

  elements.consentForm.classList.add("hidden");
  showBanner("Loading consent page...", "neutral");
  syncSubmitState();
  void bootstrap();
}

function showBindFailure(message) {
  const text = sanitizeString(message) || "Consent page failed to initialize.";
  if (elements.statusBanner) {
    elements.statusBanner.textContent = text;
    elements.statusBanner.dataset.tone = "error";
    elements.statusBanner.classList.remove("hidden");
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
  state.apiUrl = resolveApiUrl(rawApi || defaultApiUrl().toString());

  try {
    if (token) {
      state.token = token;
      const payload = await fetchJson(buildRequestUrl(state.apiUrl, state.token), {
        method: "GET"
      });
      state.smsConsent = normalizeSmsConsentPayload(payload);
      renderLoadedState(state.smsConsent);
      return;
    }

    const payload = await fetchJson(buildPublicIssueUrl(state.apiUrl), {
      method: "GET"
    });
    state.token = sanitizeString(payload?.token);
    if (!state.token) {
      throw new Error("Unable to start a public consent session.");
    }
    state.smsConsent = normalizeSmsConsentPayload(payload);
    renderLoadedState(state.smsConsent);
  } catch (error) {
    hideSuccess();
    elements.consentForm.classList.remove("hidden");
    showError(resolveErrorMessage(error));
  }
}

async function handleSubmit(event) {
  event.preventDefault();

  if (!state.apiUrl) {
    showBanner("Missing consent endpoint.", "error");
    return;
  }

  if (!elements.consentForm.checkValidity()) {
    elements.consentForm.reportValidity();
    return;
  }

  const payload = {
    approved: true,
    approvedByName: sanitizeString(elements.fullName.value),
    mobile: sanitizeString(elements.mobileNumber.value),
    reference: sanitizeString(elements.jobReference.value),
    consent: true
  };

  if (!payload.approvedByName || !payload.mobile || !elements.consentCheckbox.checked) {
    showBanner("Complete the form and confirm consent before submitting.", "error");
    return;
  }

  if (!state.token) {
    showBanner("Consent session is not ready. Reload the page and try again.", "error");
    return;
  }

  setSubmitting(true);
  showBanner("Recording consent...", "good");
  hideSuccess();

  try {
    const response = await fetchJson(buildRequestUrl(state.apiUrl, state.token), {
      method: "POST",
      body: payload
    });
    const smsConsent = normalizeSmsConsentPayload(response);
    const delivery = response?.delivery && typeof response.delivery === "object" ? response.delivery : null;
    const parts = ["Consent recorded."];

    if (delivery?.status === "sent") {
      parts.push("Your estimate text has been queued.");
    }

    if (delivery?.status === "failed") {
      parts.push("We recorded consent, but the estimate text could not be sent yet.");
    }

    if (smsConsent?.approvedAt) {
      // normalizeSmsConsentPayload() already formats approvedAt for display;
      // re-formatting it here fed an already-formatted string back through
      // Date parsing.
      parts.push(`Recorded at ${smsConsent.approvedAt}.`);
    }

    recordConsentLocally({
      name: payload.approvedByName,
      mobile: payload.mobile,
      reference: payload.reference
    });

    state.smsConsent = smsConsent;
    showBanner("Consent recorded.", "good");
    showSuccess(parts.join(" "));
    showLoadedStateForApproval();
  } catch (error) {
    showBanner(resolveErrorMessage(error), "error");
  } finally {
    setSubmitting(false);
  }
}

function renderLoadedState(smsConsent) {
  elements.consentForm.classList.remove("hidden");
  if (!smsConsent) {
    showBanner("Enter your name and mobile number to opt in.", "neutral");
    syncSubmitState();
    return;
  }

  if (smsConsent.requestedPhone) {
    elements.mobileNumber.value = smsConsent.requestedPhone;
  }

  if (smsConsent.status === "approved") {
    showBanner("Consent already recorded.", "good");
    showSuccess("This number has already opted in for TradeFlow text updates.");
    elements.consentForm.classList.add("hidden");
  } else if (smsConsent.status === "expired") {
    showBanner("This consent link has expired.", "error");
    elements.consentForm.classList.add("hidden");
  } else {
    showBanner("Review the consent terms before submitting.", "neutral");
  }

  syncSubmitState();
}

function showLoadedStateForApproval() {
  elements.consentForm.classList.add("hidden");
  elements.consentCheckbox.checked = false;
  elements.consentForm.reset();
}

function syncSubmitState() {
  const hasName = Boolean(sanitizeString(elements.fullName.value));
  const hasMobile = Boolean(sanitizeString(elements.mobileNumber.value));
  const hasConsent = elements.consentCheckbox.checked;
  const enabled = !state.submitting && hasName && hasMobile && hasConsent;

  elements.submitButton.disabled = !enabled;
}

function setSubmitting(isSubmitting) {
  state.submitting = isSubmitting;
  elements.submitButton.textContent = isSubmitting ? "Recording consent..." : "Send me text updates";
  elements.submitButton.disabled = isSubmitting;
}

function showBanner(message, tone = "good") {
  const text = sanitizeString(message);
  elements.statusBanner.textContent = text;
  elements.statusBanner.dataset.tone = tone;
  elements.statusBanner.classList.toggle("hidden", !text);
}

function showError(message) {
  showBanner(message, "error");
}

function showSuccess(message) {
  const text = sanitizeString(message);
  elements.successText.textContent = text;
  const visible = Boolean(text);
  elements.successState.classList.toggle("hidden", !visible);
  elements.successState.classList.toggle("success-enter", visible);
}

function hideSuccess() {
  elements.successState.classList.add("hidden");
  elements.successState.classList.remove("success-enter");
  elements.successText.textContent = "";
}

function recordConsentLocally(payload) {
  const recordedAt = new Date().toISOString();
  const storageRecord = {
    name: payload.name,
    mobile: payload.mobile,
    reference: payload.reference,
    recordedAt
  };

  try {
    const existingRecords = getStoredConsentRecords();
    existingRecords.push(storageRecord);
    window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(existingRecords.slice(-10)));
  } catch {
    // Ignore localStorage failures; the on-page confirmation still renders.
  }
}

function getStoredConsentRecords() {
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeSmsConsentPayload(payload) {
  const source = firstObject(payload?.smsConsent, payload?.job?.smsConsent, payload);
  if (!source || typeof source !== "object") {
    return null;
  }

  const status = sanitizeString(source.status, "");
  const approvedAt = formatRecordedAt(source.approvedAt || source.approved_at);
  const requestedAt = formatRecordedAt(source.requestedAt || source.requested_at);
  const updatedAt = formatRecordedAt(source.updatedAt || source.updated_at);

  if (!status && !approvedAt && !requestedAt && !updatedAt) {
    return null;
  }

  return {
    status: status || "requested",
    approvedAt,
    requestedAt,
    updatedAt,
    approvedByName: sanitizeString(source.approvedByName, ""),
    approvalNote: sanitizeString(source.approvalNote || source.note, ""),
    requestedPhone: sanitizeString(source.requestedPhone, "")
  };
}

function buildRequestUrl(apiUrl, token) {
  const requestUrl = new URL(apiUrl.toString());
  if (token) {
    requestUrl.searchParams.set("token", token);
  }
  return requestUrl;
}

function buildPublicIssueUrl(apiUrl) {
  const requestUrl = new URL(apiUrl.toString());
  requestUrl.hash = "";
  requestUrl.search = "";
  requestUrl.pathname = `${requestUrl.pathname.replace(/\/+$/, "")}/public`;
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

  if (!isTrustedApiOverride(apiUrl.origin)) {
    // Untrusted ?api= (or a static-host relative path) must fall back to a
    // real API host — never to GitHub Pages / marketing origins that 405 POSTs,
    // and never to attacker-controlled .test/.local hosts from a public page.
    return defaultApiUrl();
  }

  return apiUrl;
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

function resolveResponseMessage(payload, status) {
  if (payload && typeof payload === "object") {
    const detail = firstText(payload.error, payload.message, payload.detail);
    if (detail) {
      return detail;
    }
  }

  return `Request failed (${status})`;
}

function formatRecordedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return sanitizeString(value, "");
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function firstObject(...candidates) {
  for (const candidate of candidates) {
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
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

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
