import { createHash } from "node:crypto";

const DEFAULT_TIMEOUT_MS = 20_000;
const TWILIO_DEFAULT_URL = "https://api.twilio.com/2010-04-01/Accounts";
const RESEND_DEFAULT_URL = "https://api.resend.com/emails";

export function createDeliveryPipeline({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const strictMode = readBooleanFlag(env.TRADEFLOW_DELIVERY_STRICT_MODE, false);
  const smsConfiguration = resolveTwilioSmsConfiguration(env);
  const emailConfiguration = resolveResendEmailConfiguration(env);
  const smsClient = createTwilioSmsClient({
    fetchImpl,
    accountSid: env.TRADEFLOW_SMS_TWILIO_ACCOUNT_SID,
    apiKeySid: env.TRADEFLOW_SMS_TWILIO_API_KEY_SID,
    apiKeySecret: env.TRADEFLOW_SMS_TWILIO_API_KEY_SECRET,
    authToken: env.TRADEFLOW_SMS_TWILIO_AUTH_TOKEN,
    fromNumber: env.TRADEFLOW_SMS_TWILIO_FROM_NUMBER,
    url: env.TRADEFLOW_SMS_TWILIO_URL,
    timeoutMs: env.TRADEFLOW_SMS_TWILIO_TIMEOUT_MS
  });
  const emailClient = createResendEmailClient({
    fetchImpl,
    apiKey: env.TRADEFLOW_EMAIL_RESEND_API_KEY,
    fromAddress: env.TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS,
    url: env.TRADEFLOW_EMAIL_RESEND_URL,
    timeoutMs: env.TRADEFLOW_EMAIL_RESEND_TIMEOUT_MS
  });

  const smsConfigured = Boolean(smsClient);
  const emailConfigured = Boolean(emailClient);

  function getReadinessSnapshot() {
    const ready = strictMode ? smsConfigured && emailConfigured : true;

    return {
      strictMode,
      ready,
      mode: strictMode ? "real" : "fallback",
      sms: {
        configured: smsConfigured,
        provider: smsConfigured ? "twilio" : "simulated",
        reason: smsConfigured ? "configured" : "provider_configuration_missing",
        missing: smsConfigured ? [] : smsConfiguration.missing
      },
      email: {
        configured: emailConfigured,
        provider: emailConfigured ? "resend" : "simulated",
        reason: emailConfigured ? "configured" : "provider_configuration_missing",
        missing: emailConfigured ? [] : emailConfiguration.missing
      }
    };
  }

  async function send({
    channel,
    recipient,
    message,
    job,
    idempotencyKey,
    customerSignOffUrl,
    smsConsentUrl,
    deliveryMode
  } = {}) {
    const normalizedChannel = (sanitizeString(channel, 64) || "").toLowerCase();
    const sanitizedRecipient = sanitizeString(recipient, 512);
    const normalizedRecipient = normalizedChannel === "sms"
      ? toE164SmsPhoneNumber(sanitizedRecipient) || sanitizedRecipient
      : sanitizedRecipient;
    const normalizedMessage = resolveDeliveryMessage({
      channel: normalizedChannel,
      message,
      job,
      customerSignOffUrl,
      smsConsentUrl,
      deliveryMode
    });
    const normalizedIdempotencyKey = sanitizeString(idempotencyKey, 256);

    if (!normalizedChannel || !normalizedRecipient) {
      return buildDeliveryResult({
        ok: false,
        provider: "simulated",
        channel: normalizedChannel || "unknown",
        statusCode: 422,
        error: "Delivery send requires channel and recipient",
        providerStatus: "invalid_request"
      });
    }

    if (normalizedChannel === "sms") {
      if (smsClient) {
        return smsClient.send({
          recipient: normalizedRecipient,
          message: normalizedMessage,
          job,
          idempotencyKey: normalizedIdempotencyKey
        });
      }

      if (strictMode) {
        return buildDeliveryResult({
          ok: false,
          provider: "twilio",
          channel: normalizedChannel,
          statusCode: 503,
          error: "SMS provider configuration is missing",
          providerStatus: "missing_configuration"
        });
      }

      return buildSimulatedDeliveryResult({
        channel: normalizedChannel,
        recipient: normalizedRecipient,
        message: normalizedMessage,
        idempotencyKey: normalizedIdempotencyKey
      });
    }

    if (normalizedChannel === "email") {
      if (emailClient) {
        return emailClient.send({
          recipient: normalizedRecipient,
          message: normalizedMessage,
          job,
          idempotencyKey: normalizedIdempotencyKey
        });
      }

      if (strictMode) {
        return buildDeliveryResult({
          ok: false,
          provider: "resend",
          channel: normalizedChannel,
          statusCode: 503,
          error: "Email provider configuration is missing",
          providerStatus: "missing_configuration"
        });
      }

      return buildSimulatedDeliveryResult({
        channel: normalizedChannel,
        recipient: normalizedRecipient,
        message: normalizedMessage,
        idempotencyKey: normalizedIdempotencyKey
      });
    }

    return buildDeliveryResult({
      ok: false,
      provider: "simulated",
      channel: normalizedChannel || "unknown",
      statusCode: 422,
      error: `Unsupported delivery channel: ${normalizedChannel}`,
      providerStatus: "invalid_request"
    });
  }

  return {
    getReadinessSnapshot,
    send
  };
}

export function buildDeliveryMessagePreview(options = {}) {
  return resolveDeliveryMessage(options);
}

function resolveTwilioSmsConfiguration(env) {
  const accountSid = sanitizeString(env?.TRADEFLOW_SMS_TWILIO_ACCOUNT_SID, 128) || "";
  const apiKeySid = sanitizeString(env?.TRADEFLOW_SMS_TWILIO_API_KEY_SID, 128) || "";
  const apiKeySecret = sanitizeString(env?.TRADEFLOW_SMS_TWILIO_API_KEY_SECRET, 256) || "";
  const authToken = sanitizeString(env?.TRADEFLOW_SMS_TWILIO_AUTH_TOKEN, 256) || "";
  const fromNumber = sanitizeString(env?.TRADEFLOW_SMS_TWILIO_FROM_NUMBER, 64) || "";
  const hasApiKeyAuth = Boolean(apiKeySid && apiKeySecret);
  const hasAuthToken = Boolean(authToken);
  const missing = [];

  if (!accountSid) {
    missing.push("TRADEFLOW_SMS_TWILIO_ACCOUNT_SID");
  }
  if (!fromNumber) {
    missing.push("TRADEFLOW_SMS_TWILIO_FROM_NUMBER");
  }
  if (!hasApiKeyAuth && !hasAuthToken) {
    missing.push("TRADEFLOW_SMS_TWILIO_API_KEY_SID+TRADEFLOW_SMS_TWILIO_API_KEY_SECRET or TRADEFLOW_SMS_TWILIO_AUTH_TOKEN");
  }

  return { missing };
}

function resolveResendEmailConfiguration(env) {
  const apiKey = sanitizeString(env?.TRADEFLOW_EMAIL_RESEND_API_KEY, 256) || "";
  const fromAddress = sanitizeString(env?.TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS, 512) || "";
  const missing = [];

  if (!apiKey) {
    missing.push("TRADEFLOW_EMAIL_RESEND_API_KEY");
  }
  if (!fromAddress) {
    missing.push("TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS");
  }

  return { missing };
}

function createTwilioSmsClient({
  fetchImpl,
  accountSid,
  apiKeySid,
  apiKeySecret,
  authToken,
  fromNumber,
  url,
  timeoutMs
}) {
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const normalizedAccountSid = sanitizeString(accountSid, 128) || "";
  const normalizedApiKeySid = sanitizeString(apiKeySid, 128) || "";
  const normalizedApiKeySecret = sanitizeString(apiKeySecret, 256) || "";
  const normalizedAuthToken = sanitizeString(authToken, 256) || "";
  const normalizedFromNumber = sanitizeString(fromNumber, 64) || "";
  const hasApiKeyAuth = Boolean(normalizedApiKeySid && normalizedApiKeySecret);
  const hasAuthToken = Boolean(normalizedAuthToken);
  if (!normalizedAccountSid || !normalizedFromNumber || (!hasApiKeyAuth && !hasAuthToken)) {
    return null;
  }

  const endpoint = resolveTwilioMessagesEndpoint({
    accountSid: normalizedAccountSid,
    url
  });
  const timeout = parseTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);
  const basicAuthUsername = hasApiKeyAuth ? normalizedApiKeySid : normalizedAccountSid;
  const basicAuthPassword = hasApiKeyAuth ? normalizedApiKeySecret : normalizedAuthToken;
  const basicAuthToken = Buffer.from(`${basicAuthUsername}:${basicAuthPassword}`, "utf8").toString("base64");

  return {
    async send({ recipient, message, idempotencyKey }) {
      const formBody = new URLSearchParams({
        From: normalizedFromNumber,
        To: sanitizeString(recipient, 512),
        Body: sanitizeString(message, 4_000)
      });

      const response = await fetchWithTimeout({
        fetchImpl,
        timeout,
        url: endpoint,
        init: {
          method: "POST",
          headers: {
            Authorization: `Basic ${basicAuthToken}`,
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            Accept: "application/json",
            "X-Tradeflow-Idempotency-Key": sanitizeString(idempotencyKey, 256)
          },
          body: formBody
        },
        timeoutLabel: "twilio_timeout"
      });

      const payload = await safeJsonOrText(response);
      if (!response.ok) {
        return buildDeliveryResult({
          ok: false,
          provider: "twilio",
          channel: "sms",
          statusCode: response.status,
          error: extractProviderErrorMessage(payload, `twilio_http_${response.status}`),
          providerStatus: sanitizeString(payload?.status, 64) || "failed",
          providerMessageId: sanitizeString(payload?.sid, 256) || ""
        });
      }

      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return buildDeliveryResult({
          ok: false,
          provider: "twilio",
          channel: "sms",
          statusCode: response.status,
          error: "twilio_invalid_json",
          providerStatus: "failed"
        });
      }

      return buildDeliveryResult({
        ok: true,
        provider: "twilio",
        channel: "sms",
        statusCode: response.status,
        providerStatus: sanitizeString(payload.status, 64) || "sent",
        providerMessageId: sanitizeString(payload.sid, 256) || "",
        rawStatus: response.status
      });
    }
  };
}

function createResendEmailClient({ fetchImpl, apiKey, fromAddress, url, timeoutMs }) {
  if (typeof fetchImpl !== "function") {
    return null;
  }

  const normalizedApiKey = sanitizeString(apiKey, 256) || "";
  const normalizedFromAddress = sanitizeString(fromAddress, 512) || "";
  if (!normalizedApiKey || !normalizedFromAddress) {
    return null;
  }

  const endpoint = sanitizeString(url, 2_000) || RESEND_DEFAULT_URL;
  const timeout = parseTimeout(timeoutMs, DEFAULT_TIMEOUT_MS);

  return {
    async send({ recipient, message, job, idempotencyKey }) {
      const payload = {
        from: normalizedFromAddress,
        to: [sanitizeString(recipient, 512)],
        subject: buildEmailSubject(job),
        text: sanitizeString(message, 4_000)
      };

      const response = await fetchWithTimeout({
        fetchImpl,
        timeout,
        url: endpoint,
        init: {
          method: "POST",
          headers: {
            Authorization: `Bearer ${normalizedApiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
            // Resend's API honors this header for real, provider-side
            // idempotency (unlike Twilio's Messages API, which has no such
            // mechanism) -- a retried request with the same key returns the
            // original send's result instead of delivering a duplicate email.
            "Idempotency-Key": sanitizeString(idempotencyKey, 256),
            "X-Tradeflow-Idempotency-Key": sanitizeString(idempotencyKey, 256)
          },
          body: JSON.stringify(payload)
        },
        timeoutLabel: "resend_timeout"
      });

      const responsePayload = await safeJsonOrText(response);
      if (!response.ok) {
        return buildDeliveryResult({
          ok: false,
          provider: "resend",
          channel: "email",
          statusCode: response.status,
          error: extractProviderErrorMessage(responsePayload, `resend_http_${response.status}`),
          providerStatus: sanitizeString(responsePayload?.status, 64) || "failed",
          providerMessageId: sanitizeString(responsePayload?.id, 256) || ""
        });
      }

      if (!responsePayload || typeof responsePayload !== "object" || Array.isArray(responsePayload)) {
        return buildDeliveryResult({
          ok: false,
          provider: "resend",
          channel: "email",
          statusCode: response.status,
          error: "resend_invalid_json",
          providerStatus: "failed"
        });
      }

      return buildDeliveryResult({
        ok: true,
        provider: "resend",
        channel: "email",
        statusCode: response.status,
        providerStatus: sanitizeString(responsePayload.status, 64) || "sent",
        providerMessageId: sanitizeString(responsePayload.id, 256) || "",
        rawStatus: response.status
      });
    }
  };
}

function resolveTwilioMessagesEndpoint({ accountSid, url }) {
  const normalizedAccountSid = sanitizeString(accountSid, 128) || "";
  const configuredUrl = sanitizeString(url, 2_000) || "";
  const defaultEndpoint = `${TWILIO_DEFAULT_URL}/${normalizedAccountSid}/Messages.json`;

  if (!configuredUrl) {
    return defaultEndpoint;
  }

  const replacedUrl = configuredUrl.replace(/<ACCOUNT_SID>/g, normalizedAccountSid);
  let parsedUrl;
  try {
    parsedUrl = new URL(replacedUrl);
  } catch {
    return replacedUrl;
  }

  const trimmedPath = parsedUrl.pathname.replace(/\/+$/g, "");
  if (/\/Messages\.json$/i.test(trimmedPath)) {
    parsedUrl.pathname = trimmedPath;
    return parsedUrl.toString();
  }

  if (/\/Accounts$/i.test(trimmedPath)) {
    parsedUrl.pathname = `${trimmedPath}/${normalizedAccountSid}/Messages.json`;
    return parsedUrl.toString();
  }

  if (/\/Accounts\/[^/]+$/i.test(trimmedPath)) {
    parsedUrl.pathname = `${trimmedPath}/Messages.json`;
    return parsedUrl.toString();
  }

  return replacedUrl;
}

function buildDeliveryResult({
  ok,
  provider,
  channel,
  statusCode,
  error = "",
  providerStatus = "",
  providerMessageId = "",
  rawStatus = null
}) {
  return {
    ok: Boolean(ok),
    provider: sanitizeString(provider, 64) || "simulated",
    channel: sanitizeString(channel, 64) || "unknown",
    statusCode: Number.isFinite(Number(statusCode)) ? Number(statusCode) : ok ? 200 : 503,
    error: sanitizeString(error, 512) || "",
    providerStatus: sanitizeString(providerStatus, 64) || "",
    providerMessageId: sanitizeString(providerMessageId, 256) || "",
    rawStatus: Number.isFinite(Number(rawStatus)) ? Number(rawStatus) : null
  };
}

function buildSimulatedDeliveryResult({ channel, recipient, message, idempotencyKey }) {
  return buildDeliveryResult({
    ok: true,
    provider: "simulated",
    channel,
    statusCode: 200,
    providerStatus: "sent",
    providerMessageId: buildSimulatedMessageId({ channel, recipient, message, idempotencyKey })
  });
}

function buildSimulatedMessageId({ channel, recipient, message, idempotencyKey }) {
  const hash = createHash("sha256")
    .update([channel, recipient, message, idempotencyKey].join("|"), "utf8")
    .digest("hex")
    .slice(0, 24);
  return `sim_${hash}`;
}

function resolveDeliveryMessage({ channel, message, job, customerSignOffUrl, smsConsentUrl, deliveryMode }) {
  const explicitMessage = sanitizeString(message, 4_000) || "";
  if ((sanitizeString(channel, 64) || "").toLowerCase() === "sms" && deliveryMode === "sms_consent_request") {
    const consentUrl = sanitizeString(smsConsentUrl, 2_000) || "";
    return buildSmsConsentRequestMessage({
      job,
      consentUrl,
      explicitMessage
    });
  }

  const resolvedCustomerSignOffUrl = sanitizeString(
    customerSignOffUrl || job?.customerSignOff?.signOffUrl,
    2_000
  ) || "";
  const customerSummary = buildCustomerFacingDeliveryMessage({
    job,
    channel,
    customerSignOffUrl: resolvedCustomerSignOffUrl,
    smsConsentUrl
  });

  if (explicitMessage && customerSummary) {
    return `${customerSummary}\n\nCustomer message:\n${explicitMessage}`;
  }

  if (customerSummary) {
    return customerSummary;
  }

  if (explicitMessage) {
    return explicitMessage;
  }

  const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
  const tradeType = sanitizeString(job?.tradeType, 128) || "estimate";
  return `Your Tradeflow ${tradeType} is ready, ${customerName}.`;
}

function buildEmailSubject(job) {
  const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
  const tradeType = sanitizeString(job?.tradeType, 128) || "estimate";
  return `Tradeflow ${tradeType} for ${customerName}`;
}

function buildCustomerFacingDeliveryMessage({ job, channel, customerSignOffUrl, smsConsentUrl }) {
  const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
  const tradeType = sanitizeString(job?.tradeType, 128) || "estimate";
  const customerAddress = sanitizeString(job?.customer?.address, 2_000) || "";
  const summary = sanitizeString(job?.summary, 16_000) || "Summary unavailable";
  const recommendedFollowUp = sanitizeString(job?.recommendedFollowUp, 16_000) || "";
  const lineItems = Array.isArray(job?.lineItems) ? job.lineItems : [];
  const lineItemLines = [];
  let lineItemsTotal = 0;

  for (const item of lineItems) {
    const description = sanitizeString(item?.description, 256) || "";
    const quantity = toFiniteNumber(item?.quantity, NaN);
    const unitPrice = toFiniteNumber(item?.unitPrice, NaN);

    if (!description) {
      continue;
    }

    const lineTotal = Number.isFinite(quantity) && Number.isFinite(unitPrice)
      ? roundMoney(quantity * unitPrice)
      : toFiniteNumber(item?.total, NaN);
    if (!Number.isFinite(lineTotal)) {
      continue;
    }

    lineItemsTotal = roundMoney(lineItemsTotal + lineTotal);
    lineItemLines.push(
      Number.isFinite(quantity) && Number.isFinite(unitPrice)
        ? `- ${description}: ${formatQuantity(quantity)} x ${formatMoney(unitPrice)} = ${formatMoney(lineTotal)}`
        : `- ${description}: ${formatMoney(lineTotal)}`
    );
  }

  const sections = [
    `Tradeflow ${tradeType} for ${customerName}`,
    customerAddress ? `Site: ${customerAddress}` : "",
    `Summary: ${summary}`,
    lineItemLines.length ? `Line items:\n${lineItemLines.join("\n")}` : "Line items: None provided",
    `Estimate total: ${formatMoney(lineItemsTotal)}`,
    customerSignOffUrl ? `Review and sign off: ${customerSignOffUrl}` : "",
    channel === "sms" && smsConsentUrl ? `Text message consent: ${smsConsentUrl}` : "",
    channel === "email" ? "Reply if you would like to review the estimate." : ""
  ];

  if (recommendedFollowUp) {
    sections.push(`Recommended follow-up: ${recommendedFollowUp}`);
  }

  return sections.filter(Boolean).join("\n\n");
}

function buildSmsConsentRequestMessage({ job, consentUrl, explicitMessage }) {
  const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
  const lines = [
    `TradeFlow text consent needed for ${customerName}.`,
    consentUrl ? `Review and consent here: ${consentUrl}` : "Review and consent through the TradeFlow app."
  ];

  const extraMessage = sanitizeString(explicitMessage, 4_000) || "";
  if (extraMessage) {
    lines.push(extraMessage);
  }

  return lines.join("\n\n");
}

function formatQuantity(value) {
  const rounded = roundMoney(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

function formatMoney(value) {
  const rounded = roundMoney(value);
  if (!Number.isFinite(rounded)) {
    return "$0.00";
  }

  return `$${rounded.toFixed(2)}`;
}

function roundMoney(value) {
  const number = toFiniteNumber(value, NaN);
  if (!Number.isFinite(number)) {
    return NaN;
  }

  return Math.round(number * 100) / 100;
}

function toFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function extractProviderErrorMessage(payload, fallback) {
  if (!payload) {
    return fallback;
  }

  if (typeof payload === "string") {
    return sanitizeString(payload, 512) || fallback;
  }

  if (typeof payload === "object") {
    return sanitizeString(payload.error?.message, 512)
      || sanitizeString(payload.error, 512)
      || sanitizeString(payload.message, 512)
      || fallback;
  }

  return fallback;
}

async function fetchWithTimeout({ fetchImpl, timeout, url, init, timeoutLabel }) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutHandle = controller
    ? setTimeout(() => controller.abort(), timeout)
    : null;

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller ? controller.signal : undefined
    });
  } catch (error) {
    if (error && typeof error === "object" && error.name === "AbortError") {
      throw new Error(timeoutLabel || "request_timeout");
    }

    throw error;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

async function safeJsonOrText(response) {
  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function parseTimeout(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return Math.min(Math.max(Math.trunc(parsed), 1), 120_000);
}

function readBooleanFlag(value, fallback = false) {
  const normalized = (sanitizeString(value, 64) || "").toLowerCase();
  if (!normalized) {
    return Boolean(fallback);
  }

  return ["1", "true", "yes", "on"].includes(normalized);
}

function toE164SmsPhoneNumber(value) {
  const digits = sanitizeString(value, 128)?.replace(/\D+/g, "") || "";
  if (!digits) {
    return "";
  }

  if (digits.length === 10) {
    return `+1${digits}`;
  }

  if (digits.length === 11 && digits.startsWith("1")) {
    return `+${digits}`;
  }

  if (digits.length >= 8) {
    return `+${digits}`;
  }

  return "";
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
