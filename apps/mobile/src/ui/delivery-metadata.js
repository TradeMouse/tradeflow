export function buildDeliveryMetadataView(delivery, customerSignOffInput = null, smsConsentInput = null) {
  const deliverySource = delivery && typeof delivery === "object" ? delivery : null;
  const customerSignOff = buildCustomerSignOffView(
    customerSignOffInput && typeof customerSignOffInput === "object"
      ? customerSignOffInput
      : deliverySource?.customerSignOff
  );
  const smsConsent = buildSmsConsentView(
    smsConsentInput && typeof smsConsentInput === "object"
      ? smsConsentInput
      : deliverySource?.smsConsent
  );

  if (!deliverySource && !customerSignOff && !smsConsent) {
    return null;
  }

  const status = sanitize(deliverySource?.status) || "unknown";
  const channel = sanitize(deliverySource?.channel) || "unknown";
  const recipient = sanitize(deliverySource?.recipient) || "unknown";
  const idempotencyKey = sanitize(deliverySource?.idempotencyKey);
  const attempts = Array.isArray(deliverySource?.attempts) ? deliverySource.attempts.filter(Boolean) : [];
  const explicitAttemptCount = toPositiveInteger(deliverySource?.attemptCount);
  const attemptCount = explicitAttemptCount || attempts.length || 0;
  const targets = normalizeDeliveryTargets(deliverySource?.targets);
  const latestAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;
  const latestTarget = targets.length > 0 ? targets[targets.length - 1] : null;
  const normalizedTargets = targets.length > 0
    ? targets
    : channel !== "unknown" && recipient !== "unknown"
      ? [{ channel, recipient, status, provider: sanitize(latestAttempt?.provider), lastError: "" }]
      : [];
  const targetCount = toPositiveInteger(deliverySource?.targetCount) || normalizedTargets.length || 0;
  const provider = sanitize(deliverySource?.provider) || sanitize(latestTarget?.provider) || sanitize(latestAttempt?.provider);
  const lastAttemptAt =
    sanitize(deliverySource?.lastAttemptAt)
    || sanitize(latestAttempt?.attemptedAt)
    || sanitize(latestTarget?.attemptedAt);

  return {
    status,
    channel,
    recipient,
    attemptCount,
    targetCount,
    targets: normalizedTargets,
    provider,
    idempotencyKey,
    lastAttemptAt: formatIsoTimestamp(lastAttemptAt),
    customerSignOff,
    smsConsent
  };
}

function toPositiveInteger(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return 0;
  }

  const normalized = Math.floor(parsed);
  return normalized > 0 ? normalized : 0;
}

function sanitize(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeDeliveryTargets(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const channel = sanitize(item.channel);
    const recipient = sanitize(item.recipient);
    if (!channel || !recipient) {
      continue;
    }

    normalized.push({
      channel,
      recipient,
      status: sanitize(item.status) || "",
      provider: sanitize(item.provider) || "",
      providerStatus: sanitize(item.providerStatus) || "",
      providerMessageId: sanitize(item.providerMessageId) || "",
      error: sanitize(item.error) || sanitize(item.lastError) || "",
      idempotencyKey: sanitize(item.idempotencyKey) || "",
      attemptedAt: sanitize(item.attemptedAt) || ""
    });
  }

  return normalized;
}

function formatIsoTimestamp(value) {
  const source = sanitize(value);
  if (!source) {
    return "";
  }

  const date = new Date(source);
  if (Number.isNaN(date.getTime())) {
    return source;
  }

  return date.toISOString();
}

function buildCustomerSignOffView(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const status = normalizeCustomerSignOffStatus(value.status || value.state);
  const note = sanitize(
    value.note
    || value.customerNote
    || value.message
    || value.customerMessage
    || value.approvalNote
  );
  const createdAt = formatIsoTimestamp(value.createdAt || value.requestedAt || value.sentAt);
  const viewedAt = formatIsoTimestamp(value.viewedAt || value.viewed_at);
  const signedOffAt = formatIsoTimestamp(
    value.signedOffAt
    || value.signed_off_at
    || value.approvedAt
    || value.approved_at
  );
  const expiredAt = formatIsoTimestamp(value.expiredAt || value.expired_at);
  const updatedAt = formatIsoTimestamp(value.updatedAt || value.updated_at);
  const expiresAt = formatIsoTimestamp(value.expiresAt || value.expires_at);

  if (!status && !note && !createdAt && !viewedAt && !signedOffAt && !expiredAt && !updatedAt && !expiresAt) {
    return null;
  }

  return {
    status: status || "pending",
    statusLabel: toReadableCustomerSignOffStatus(status || "pending"),
    note,
    createdAt,
    viewedAt,
    signedOffAt,
    expiredAt,
    updatedAt,
    expiresAt
  };
}

function buildSmsConsentView(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const status = normalizeSmsConsentStatus(value.status || value.state);
  const note = sanitize(
    value.note
    || value.customerNote
    || value.message
    || value.customerMessage
    || value.approvalNote
  );
  const requestedAt = formatIsoTimestamp(value.requestedAt || value.requested_at || value.issuedAt || value.issued_at);
  const approvedAt = formatIsoTimestamp(value.approvedAt || value.approved_at);
  const updatedAt = formatIsoTimestamp(value.updatedAt || value.updated_at);
  const expiresAt = formatIsoTimestamp(value.expiresAt || value.expires_at);
  const requestedPhone = sanitize(value.requestedPhone || value.phone || value.mobile);

  if (!status && !note && !requestedAt && !approvedAt && !updatedAt && !expiresAt && !requestedPhone) {
    return null;
  }

  return {
    status: status || "requested",
    statusLabel: toReadableSmsConsentStatus(status || "requested"),
    note,
    requestedAt,
    approvedAt,
    updatedAt,
    expiresAt,
    requestedPhone
  };
}

function normalizeSmsConsentStatus(value) {
  const normalized = sanitize(value).toLowerCase().replace(/-/g, "_");
  switch (normalized) {
    case "requested":
    case "approved":
    case "expired":
      return normalized;
    default:
      return normalized;
  }
}

function toReadableSmsConsentStatus(status) {
  switch (status) {
    case "requested":
      return "Requested";
    case "approved":
      return "Approved";
    case "expired":
      return "Expired";
    default:
      return "Unknown";
  }
}

function normalizeCustomerSignOffStatus(value) {
  const normalized = sanitize(value).toLowerCase().replace(/-/g, "_");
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

function toReadableCustomerSignOffStatus(status) {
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
