import { sanitizeString } from "./utils/sanitize.js";

const CONSENT_STORAGE_KEY = "tradeflow.smsConsentRecords";

const elements = {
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

const state = {
  submitting: false
};

elements.consentForm.addEventListener("submit", handleSubmit);
elements.consentCheckbox.addEventListener("change", syncSubmitState);
elements.fullName.addEventListener("input", syncSubmitState);
elements.mobileNumber.addEventListener("input", syncSubmitState);

syncSubmitState();

async function handleSubmit(event) {
  event.preventDefault();

  if (!elements.consentForm.checkValidity()) {
    elements.consentForm.reportValidity();
    return;
  }

  const payload = {
    name: sanitizeString(elements.fullName.value),
    mobile: sanitizeString(elements.mobileNumber.value),
    reference: sanitizeString(elements.jobReference.value),
    consent: String(elements.consentCheckbox.checked)
  };

  if (!payload.name || !payload.mobile || payload.consent !== "true") {
    showBanner("Complete the form and confirm consent before submitting.", "error");
    return;
  }

  setSubmitting(true);
  showBanner("Recording consent...", "good");
  hideSuccess();

  try {
    const recordedAt = await persistConsent(payload);
    const digits = maskPhone(payload.mobile);
    const reference = sanitizeString(payload.reference);
    const parts = [`Consent recorded for ${payload.name}.`];

    if (digits) {
      parts.push(`We captured the number ending in ${digits}.`);
    }

    if (reference) {
      parts.push(`Reference: ${reference}.`);
    }

    if (recordedAt) {
      parts.push(`Recorded at ${formatRecordedAt(recordedAt)}.`);
    }

    showBanner("Consent recorded.", "good");
    showSuccess(parts.join(" "));
    elements.consentForm.reset();
  } finally {
    setSubmitting(false);
    syncSubmitState();
  }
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

function showSuccess(message) {
  elements.successText.textContent = sanitizeString(message);
  elements.successState.classList.toggle("hidden", !sanitizeString(message));
}

function hideSuccess() {
  elements.successState.classList.add("hidden");
  elements.successText.textContent = "";
}

async function persistConsent(payload) {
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

  try {
    const response = await fetch(elements.consentForm.action || "./sms-consent", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        ...payload,
        consent: true
      })
    });

    const data = await safeJson(response);
    return sanitizeString(data?.submittedAt) || recordedAt;
  } catch {
    return recordedAt;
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

function maskPhone(value) {
  const digits = sanitizeString(value).replace(/\D+/g, "");
  if (digits.length < 4) {
    return "";
  }

  return digits.slice(-4);
}

function formatRecordedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
