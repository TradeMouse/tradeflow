const CONTEXT_DEFAULT_MESSAGES = Object.freeze({
  jobs_list: "Could not load jobs. Check your connection and try again.",
  create_job: "Could not create a new draft job. Please retry.",
  job_detail: "Could not load job details. Please try again.",
  job_refresh: "Could not refresh this job. Please try again.",
  voice_capture: "Voice processing is temporarily unavailable. Please retry.",
  photo_capture: "Could not attach photo. Please retry.",
  approve_send: "Approve/send request failed. Please retry.",
  default: "Something went wrong. Please try again."
});

export function toUserFacingErrorMessage(error, { context = "default" } = {}) {
  const status = Number(error?.status);
  const rawMessage = normalize(error?.message).toLowerCase();
  const defaultMessage = CONTEXT_DEFAULT_MESSAGES[context] || CONTEXT_DEFAULT_MESSAGES.default;

  if (context === "approve_send" && error?.approvedJob) {
    if (status === 422) {
      return "Job approved, but send could not complete because customer contact details are missing.";
    }
    if (status === 401 || status === 403) {
      return "Job approved, but send could not complete due to access permissions.";
    }
    if (status >= 500 || status === 502 || status === 503 || isNetworkLikeError(error, rawMessage)) {
      return "Job approved, but send is temporarily unavailable. Please retry.";
    }
    return "Job approved, but send did not complete. Please retry.";
  }

  if (status === 401 || status === 403) {
    return "Access denied. Check your app access settings and try again.";
  }

  if (status === 404) {
    return "Requested job was not found. Refresh and try again.";
  }

  if (status === 409) {
    return "Job state changed and cannot continue in the current step. Refresh and retry.";
  }

  if (status === 422) {
    return "Missing or invalid data for this action. Review inputs and try again.";
  }

  if (status === 400) {
    if (rawMessage.includes("backend url") || rawMessage.includes("http or https") || rawMessage.includes("insecure")) {
      return "Backend connection settings are invalid or not allowed. Update base URL and retry.";
    }
    return "Request could not be processed. Review configuration and try again.";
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
    message: normalize(error?.message),
    hasApprovedJob: Boolean(error?.approvedJob)
  };
  console.warn(`[tradeflow-mobile][${context}]`, details);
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

function normalize(value) {
  return typeof value === "string" ? value.trim() : "";
}
