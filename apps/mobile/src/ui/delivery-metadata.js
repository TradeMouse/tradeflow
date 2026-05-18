export function buildDeliveryMetadataView(delivery) {
  if (!delivery || typeof delivery !== "object") {
    return null;
  }

  const status = sanitize(delivery.status) || "unknown";
  const channel = sanitize(delivery.channel) || "unknown";
  const recipient = sanitize(delivery.recipient) || "unknown";
  const idempotencyKey = sanitize(delivery.idempotencyKey);
  const attempts = Array.isArray(delivery.attempts) ? delivery.attempts.filter(Boolean) : [];
  const explicitAttemptCount = toPositiveInteger(delivery.attemptCount);
  const attemptCount = explicitAttemptCount || attempts.length || 0;
  const latestAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;
  const provider = sanitize(latestAttempt?.provider);
  const lastAttemptAt = sanitize(delivery.lastAttemptAt) || sanitize(latestAttempt?.attemptedAt);

  return {
    status,
    channel,
    recipient,
    attemptCount,
    provider,
    idempotencyKey,
    lastAttemptAt: formatIsoTimestamp(lastAttemptAt)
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
