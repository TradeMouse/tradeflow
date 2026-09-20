import { createHash, randomBytes } from "node:crypto";

export function createPublicSmsConsentSupport({
  smsConsentTokenTtlMs,
  smsConsentPageBaseUrl
} = {}) {
  function createSmsConsentIssue({ requestOrigin, channel }) {
    const token = createSmsConsentToken();
    const issuedAt = new Date().toISOString();
    const ttlMs = Number.isFinite(Number(smsConsentTokenTtlMs)) && Number(smsConsentTokenTtlMs) > 0
      ? Number(smsConsentTokenTtlMs)
      : 604_800_000;

    return {
      token,
      tokenHash: hashSmsConsentToken(token),
      issuedAt,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      consentUrl: buildSmsConsentPageUrl({ requestOrigin, token }),
      deliveryChannel: sanitizeString(channel, 64) || ""
    };
  }

  function createSmsConsentRecord({
    tokenHash,
    issuedAt,
    expiresAt,
    deliveryChannel,
    requestedPhone
  }) {
    return {
      tokenHash: sanitizeString(tokenHash, 128) || "",
      issuedAt,
      expiresAt,
      status: "requested",
      requestedAt: issuedAt,
      approvedAt: "",
      approvedByName: "",
      approvalNote: "",
      note: "",
      updatedAt: issuedAt,
      deliveryChannel: sanitizeString(deliveryChannel, 64) || "",
      requestedPhone: sanitizeString(requestedPhone, 128) || ""
    };
  }

  function normalizeSmsConsent(value) {
    if (!value || typeof value !== "object") {
      return null;
    }

    const tokenHash = sanitizeString(value.tokenHash, 128);
    const issuedAt = sanitizeString(value.issuedAt, 64) || "";
    const expiresAt = sanitizeString(value.expiresAt, 64);
    if (!tokenHash || !expiresAt) {
      return null;
    }

    const requestedAt = sanitizeString(value.requestedAt, 64) || issuedAt;
    const approvedAt = sanitizeString(value.approvedAt, 64) || "";
    const note = sanitizeString(
      value.note
      || value.customerNote
      || value.message
      || value.customerMessage
      || value.approvalNote,
      2_000
    ) || "";

    return {
      tokenHash,
      issuedAt,
      expiresAt,
      status: sanitizeString(value.status, 64) || "requested",
      requestedAt,
      approvedAt,
      approvedByName: sanitizeString(value.approvedByName, 128) || "",
      approvalNote: sanitizeString(value.approvalNote, 2_000) || note,
      note,
      updatedAt: sanitizeString(value.updatedAt, 64) || "",
      deliveryChannel: sanitizeString(value.deliveryChannel, 64) || "",
      requestedPhone: sanitizeString(value.requestedPhone, 128) || ""
    };
  }

  function buildPublicSmsConsentView(smsConsent) {
    return {
      status: sanitizeString(smsConsent?.status, 64) || "requested",
      issuedAt: sanitizeString(smsConsent?.issuedAt, 64) || "",
      requestedAt: sanitizeString(smsConsent?.requestedAt, 64) || "",
      approvedAt: sanitizeString(smsConsent?.approvedAt, 64) || "",
      approvedByName: sanitizeString(smsConsent?.approvedByName, 128) || "",
      approvalNote: sanitizeString(smsConsent?.approvalNote, 2_000) || sanitizeString(smsConsent?.note, 2_000) || "",
      note: sanitizeString(smsConsent?.note, 2_000) || sanitizeString(smsConsent?.approvalNote, 2_000) || "",
      updatedAt: sanitizeString(smsConsent?.updatedAt, 64) || "",
      deliveryChannel: sanitizeString(smsConsent?.deliveryChannel, 64) || "",
      requestedPhone: sanitizeString(smsConsent?.requestedPhone, 128) || ""
    };
  }

  function buildSmsConsentRequestMessage({ job, smsConsentUrl } = {}) {
    const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
    const link = sanitizeString(smsConsentUrl, 2_000) || "";
    const lines = [
      `TradeFlow text consent needed for ${customerName}.`,
      link ? `Review and consent here: ${link}` : "Review and consent through the TradeFlow app."
    ];

    return lines.join("\n\n");
  }

  function buildSmsConsentPageUrl({ requestOrigin, token }) {
    const fallbackBase = `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/sms-consent`;
    const configuredBase = sanitizeString(smsConsentPageBaseUrl, 2_000) || fallbackBase;

    try {
      const resolved = new URL(configuredBase);
      resolved.searchParams.set("token", token);
      if (!resolved.searchParams.has("api")) {
        resolved.searchParams.set(
          "api",
          `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/api/sms-consents`
        );
      }
      return resolved.toString();
    } catch {
      const resolved = new URL(fallbackBase);
      resolved.searchParams.set("token", token);
      resolved.searchParams.set(
        "api",
        `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/api/sms-consents`
      );
      return resolved.toString();
    }
  }

  function isSmsConsentExpired(smsConsent, nowMs = Date.now()) {
    // Fail closed: a missing or unparseable expiresAt must never be treated as
    // "never expires" — that would let a malformed record stay valid forever.
    const expiryTime = Date.parse(sanitizeString(smsConsent?.expiresAt, 64) || "");
    if (!Number.isFinite(expiryTime)) {
      return true;
    }

    return nowMs >= expiryTime;
  }

  function createSmsConsentToken() {
    return randomBytes(32).toString("base64url");
  }

  function hashSmsConsentToken(token) {
    return createHash("sha256").update(sanitizeString(token, 256) || "", "utf8").digest("hex");
  }

  return {
    createSmsConsentIssue,
    createSmsConsentRecord,
    normalizeSmsConsent,
    buildPublicSmsConsentView,
    buildSmsConsentRequestMessage,
    buildSmsConsentPageUrl,
    hashSmsConsentToken,
    isSmsConsentExpired
  };
}

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.slice(0, maxLength);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }

  return null;
}
