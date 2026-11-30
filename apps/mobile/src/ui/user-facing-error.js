import { captureHandledError } from "../telemetry/crash-reporting.js";
import { sanitizeString } from "../utils/sanitize.js";

const CONTEXT_DEFAULT_MESSAGES = Object.freeze({
  jobs_list: "Couldn't load your jobs. Check your connection and try again.",
  create_job: "Couldn't start a new job. Please retry.",
  create_job_quick: "Couldn't start a quick draft. Please retry.",
  job_detail: "Couldn't load this job. Please try again.",
  job_refresh: "Couldn't refresh this job. Please try again.",
  config_validate: "Couldn't verify setup. Check your info and try again.",
  voice_capture: "Voice processing is temporarily unavailable. Please retry.",
  photo_capture: "Couldn't add photo. Please retry.",
  approve_send: "Couldn't send this job. Please retry.",
  default: "Something went wrong. Please try again."
});

export function toUserFacingErrorMessage(error, { context = "default" } = {}) {
  const status = Number(error?.status);
  const rawMessage = normalize(error?.message).toLowerCase();
  const defaultMessage = CONTEXT_DEFAULT_MESSAGES[context] || CONTEXT_DEFAULT_MESSAGES.default;

  if (status === 402 || isBillingEntitlementError(error, rawMessage)) {
    const billingCopy = resolveBillingGateCopy(error);
    if (billingCopy) {
      return context === "approve_send" && error?.approvedJob
        ? `Job was approved, but ${billingCopy.charAt(0).toLowerCase()}${billingCopy.slice(1)}`
        : billingCopy;
    }
    return context === "approve_send" && error?.approvedJob
      ? "Job was approved, but sending needs an active Tradeflow plan. Open Settings → Plan & billing."
      : "This action needs an active Tradeflow plan. Open Settings → Plan & billing to update payment.";
  }

  if (context === "approve_send" && error?.approvedJob) {
    if (status === 422) {
      return "Job was approved, but we couldn't send it because customer contact details are missing.";
    }
    if (status === 401 || status === 403) {
      return "Job was approved, but send failed due to account permissions.";
    }
    if (status >= 500 || status === 502 || status === 503 || isNetworkLikeError(error, rawMessage)) {
      return "Job was approved, but send is temporarily unavailable. Please retry.";
    }
    return "Job was approved, but send did not complete. Please retry.";
  }

  if (status === 401 || status === 403) {
    if (
      rawMessage.includes("session")
      || rawMessage.includes("sign in again")
      || rawMessage.includes("sign-in again")
    ) {
      return "Your session expired. Sign in again to continue.";
    }
    return "You don't have access for this action. Check your app access settings and try again.";
  }

  if (status === 404) {
    return "This job was not found. Refresh and try again.";
  }

  if (status === 409) {
    return "This job changed while you were working. Refresh and try again.";
  }

  if (status === 422) {
    return "Some required details are missing. Review and try again.";
  }

  if (context === "voice_capture" && (status === 502 || status === 503)) {
    const voiceFailureDetail = resolveVoiceFailureDetail(error, rawMessage);
    if (voiceFailureDetail) {
      return `Voice processing failed: ${voiceFailureDetail}. Please retry.`;
    }

    return defaultMessage;
  }

  if (status === 400) {
    if (rawMessage.includes("backend url") || rawMessage.includes("http or https") || rawMessage.includes("insecure")) {
      return "Connection settings look invalid. Open Settings and try again.";
    }
    return "Request could not be completed. Review your settings and try again.";
  }

  if (status === 502 || status === 503) {
    return "Service is temporarily unavailable. Please retry.";
  }

  if (isNetworkLikeError(error, rawMessage)) {
    return "Can't connect right now. Check your network and try again.";
  }

  return defaultMessage;
}

export function logUiError(context, error) {
  const details = {
    name: normalize(error?.name),
    status: Number.isFinite(Number(error?.status)) ? Number(error.status) : null,
    message: summarizeErrorMessage(error?.message),
    responseDetail: summarizeErrorMessage(error?.responseDetail || error?.responsePayload?.detail || error?.responsePayload?.error),
    hasApprovedJob: Boolean(error?.approvedJob)
  };
  console.warn(`[tradeflow-mobile][${context}]`, details);
  void captureHandledError(error, context, details);
}

function isNetworkLikeError(error, messageLower) {
  if (!error) {
    return false;
  }

  const name = normalize(error?.name).toLowerCase();
  if (name === "typeerror") {
    return true;
  }

  if (messageLower.includes("network") || messageLower.includes("fetch")) {
    return true;
  }

  return false;
}

function isBillingEntitlementError(error, messageLower) {
  const code = normalize(error?.responsePayload?.code).toLowerCase();
  if (code === "billing_entitlement_denied" || code === "voice_estimate_limit_reached") {
    return true;
  }
  return messageLower.includes("past due")
    || messageLower.includes("active tradeflow plan")
    || messageLower.includes("plan & billing");
}

function resolveBillingGateCopy(error) {
  const apiMessage = normalize(error?.responsePayload?.error || error?.message);
  if (!apiMessage) {
    return "";
  }
  if (apiMessage.length > 220) {
    return `${apiMessage.slice(0, 217)}...`;
  }
  return apiMessage;
}

function normalize(value) {
  return typeof value === "string" ? value.trim() : "";
}

function resolveVoiceFailureDetail(error, rawMessage) {
  const candidates = [
    error?.responseDetail,
    error?.responsePayload?.detail,
    error?.responsePayload?.error,
    error?.message
  ];

  for (const candidate of candidates) {
    const detail = summarizeErrorMessage(candidate);
    if (isUsefulVoiceFailureDetail(detail, rawMessage)) {
      return detail;
    }
  }

  return "";
}

function isUsefulVoiceFailureDetail(detail, rawMessage) {
  const normalized = normalize(detail).toLowerCase();
  if (!normalized) {
    return false;
  }

  if (normalized === "provider request failed") {
    return false;
  }

  // Drop generic HTTP status wrappers like "request failed (503)" — they add
  // no actionable detail beyond the status the caller already surfaced.
  if (/^request failed \(\d*\)$/.test(normalized)) {
    return false;
  }

  const genericVoiceFailures = new Set([
    "service is temporarily unavailable. please retry.",
    "voice processing is temporarily unavailable. please retry."
  ]);
  if (normalized === rawMessage && genericVoiceFailures.has(normalized)) {
    return false;
  }

  return true;
}

function summarizeErrorMessage(value) {
  const text = sanitizeString(value, "");
  if (!text) {
    return "";
  }

  const withoutTokens = text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]");
  const withoutUrls = withoutTokens.replace(/https?:\/\/[^\s)]+/gi, "[redacted-url]");
  const normalized = withoutUrls.replace(/\s+/g, " ").trim();
  if (normalized.length <= 120) {
    return normalized;
  }

  return `${normalized.slice(0, 117)}...`;
}
