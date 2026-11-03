import { createHash } from "node:crypto";
import { decodeRouteParam } from "../utils/route-params.js";

// The send flow is a read-check-send-write sequence (load the job, check the
// attempt list, call the delivery provider, write the whole job back) with
// no lock across the request. Two concurrent sends for the same job could
// both pass the idempotency check, both reach the provider, and then race on
// the final `upsert` -- last write wins, so one attempt's record (and the
// sign-off token hash minted for it) is silently lost. This per-(org, job)
// lock serializes the whole sequence so a second concurrent send always
// observes the first send's already-recorded attempt instead of duplicating
// it.
const jobSendLocksByKey = new Map();

function withJobSendLock(lockKey, task) {
  const previousTail = jobSendLocksByKey.get(lockKey) || Promise.resolve();
  const settled = previousTail.then(task, task);
  const tail = settled.then(
    () => undefined,
    () => undefined
  );
  jobSendLocksByKey.set(lockKey, tail);
  tail.finally(() => {
    if (jobSendLocksByKey.get(lockKey) === tail) {
      jobSendLocksByKey.delete(lockKey);
    }
  });
  return settled;
}

// Caps how many delivery attempts are retained on a job record. Without a cap, a
// chatty job's attempts array — and the full-record rewrite that goes with every
// send — grows without bound. attemptNumber/attemptCount stay monotonic so the
// audit story doesn't silently renumber; only the oldest raw attempt objects age
// out of storage.
const MAX_RETAINED_DELIVERY_ATTEMPTS = 20;

export function createJobSendRouteSupport({
  authenticate,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  getStore,
  sanitizeString,
  sanitizePositiveInteger,
  resolveRequestOrigin,
  publicCustomerSignOff,
  publicSmsConsent,
  smsConsentRegistry,
  deliveryPipeline,
  observability,
  sanitizeProviderMetricReason,
  normalizeDelivery,
  smsConsentPageBaseUrl,
  persistenceStrictMode = false,
  tokenMap,
  sessionStore,
  assertOrgEntitled = null,
  recordSuccessfulSmsSend = null
} = {}) {
  function parseJobSendRoute(pathname) {
    const match = /^\/api\/jobs\/([^/]+)\/send$/.exec(pathname);
    if (!match) {
      return null;
    }

    return {
      jobId: decodeRouteParam(match[1])
    };
  }

  async function handleJobSendRequest(request, response, { jobId, requestContext } = {}) {
    const auth = authenticate(request, tokenMap, sessionStore);
    if (!auth.ok) {
      writeJson(response, auth.status, { error: auth.error });
      return;
    }

    const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
    if (!orgResolution.ok) {
      writeJson(response, 403, { error: orgResolution.error });
      return;
    }

    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    if (typeof assertOrgEntitled === "function") {
      const entitlement = await assertOrgEntitled(request, { feature: "send" });
      if (!entitlement.ok) {
        writeJson(response, entitlement.status || 402, entitlement.body || { error: "Billing entitlement denied" });
        return;
      }
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const message = sanitizeString(payload?.message, 4_000) || "";
    const deliveryTargets = normalizeSendTargets(payload);

    if (deliveryTargets.length === 0) {
      writeJson(response, 422, {
        error: "Send request requires channel and recipient or deliveries"
      });
      return;
    }

    const lockKey = `${orgResolution.orgId}::${jobId}`;
    return withJobSendLock(lockKey, () =>
      runLockedJobSendRequest({
        request,
        response,
        jobId,
        requestContext,
        orgResolution,
        payload,
        message,
        deliveryTargets
      })
    );
  }

  async function runLockedJobSendRequest({
    request,
    response,
    jobId,
    requestContext,
    orgResolution,
    payload,
    message,
    deliveryTargets
  }) {
    const lookupResult = await getStore().findByOrgAndId(orgResolution.orgId, jobId);
    if (!lookupResult.job) {
      writeJson(response, 404, {
        error: "Job not found",
        persistence: lookupResult.persistence
      });
      return;
    }

    if (lookupResult.job.status !== "approved") {
      writeJson(response, 409, {
        error: `Job must be approved before send (current status: ${lookupResult.job.status})`,
        persistence: lookupResult.persistence
      });
      return;
    }

    if (persistenceStrictMode && lookupResult.persistence?.persisted === false) {
      observability.recordSendCall({ success: false, replayed: false });
      observability.log("warn", "send_delivery_persist_failed", {
        requestId: requestContext?.requestId || "",
        orgId: orgResolution.orgId,
        jobId,
        reason: sanitizeProviderMetricReason(lookupResult.persistence?.reason || "persistence_degraded"),
        statusCode: 503
      });

      writeJson(response, 503, {
        error: "Persistent job storage is degraded; send blocked before delivery.",
        persistence: lookupResult.persistence
      });
      return;
    }

    const idempotencyKey = resolveSendIdempotencyKey(request, payload, {
      jobId,
      message,
      targets: deliveryTargets
    });
    const existingDelivery = typeof normalizeDelivery === "function"
      ? normalizeDelivery(lookupResult.job.delivery)
      : lookupResult.job.delivery || null;
    const existingAttempts = Array.isArray(existingDelivery?.attempts) ? existingDelivery.attempts : [];
    const approvedSmsRecipients = await buildApprovedSmsRecipientSet(orgResolution.orgId);
    const existingAttempt = findDeliveryAttemptByIdempotencyKey(existingAttempts, idempotencyKey);
    const supersedeConsentGatedAttempt = Boolean(
      existingAttempt
      && shouldSupersedeConsentGatedAttempt(existingAttempt, {
        deliveryTargets,
        approvedSmsRecipients
      })
    );
    if (existingAttempt && !supersedeConsentGatedAttempt) {
      const replayStatus = resolveDeliveryAttemptResponseStatus(existingAttempt);
      observability.recordSendCall({ success: replayStatus < 400, replayed: true });

      const replayDelivery = existingDelivery || lookupResult.job.delivery || null;
      const replayBody = {
        job: lookupResult.job,
        delivery: replayDelivery,
        idempotency: {
          key: idempotencyKey,
          replayed: true
        },
        persistence: lookupResult.persistence
      };
      if (replayStatus >= 400) {
        replayBody.error = sanitizeString(existingAttempt.error || existingAttempt.lastError, 512) || "Delivery send failed";
      }

      writeJson(response, replayStatus, replayBody);
      return;
    }

    const retainedAttempts = supersedeConsentGatedAttempt
      ? existingAttempts.filter((attempt) => sanitizeString(attempt?.idempotencyKey, 256) !== idempotencyKey)
      : existingAttempts;
    const deliveryChannel = deliveryTargets.length === 1 ? deliveryTargets[0].channel : "multi";
    const requestOrigin = resolveRequestOrigin(request);
    const smsConsentPageUrl = buildSmsConsentPageUrl({
      requestOrigin,
      smsConsentPageBaseUrl
    });
    const targetPlans = deliveryTargets.map((target) => {
      const channel = sanitizeString(target?.channel, 64) || "";
      const rawRecipient = sanitizeString(target?.recipient, 512) || "";
      const isSms = channel.toLowerCase() === "sms";
      const recipient = isSms ? toE164SmsPhoneNumber(rawRecipient) || rawRecipient : rawRecipient;
      const normalizedPhone = isSms ? normalizePhoneNumber(rawRecipient) : "";
      // An SMS target with no extractable digits (e.g. a typo'd recipient) must not
      // silently skip the consent gate just because normalizedPhone is falsy — it
      // needs consent exactly like any other unapproved number, not a free pass.
      const requiresSmsConsent = isSms && !(normalizedPhone && approvedSmsRecipients.has(normalizedPhone));

      return {
        target: isSms ? { ...target, channel, recipient } : target,
        channel,
        recipient,
        normalizedPhone,
        requiresSmsConsent
      };
    });
    const hasConsentRequest = targetPlans.some((plan) => plan.requiresSmsConsent);
    const hasActualEstimateTargets = targetPlans.some((plan) => !plan.requiresSmsConsent);
    const existingSmsConsent = typeof publicSmsConsent?.normalizeSmsConsent === "function"
      ? publicSmsConsent.normalizeSmsConsent(lookupResult.job.smsConsent)
      : lookupResult.job.smsConsent || null;
    const smsConsentIssue = hasConsentRequest
      ? publicSmsConsent.createSmsConsentIssue({
          requestOrigin,
          channel: "sms"
        })
      : null;
    const nextSmsConsent = hasConsentRequest
      ? publicSmsConsent.createSmsConsentRecord({
          tokenHash: smsConsentIssue.tokenHash,
          issuedAt: smsConsentIssue.issuedAt,
          expiresAt: smsConsentIssue.expiresAt,
          deliveryChannel: "sms",
          requestedPhone: targetPlans.find((plan) => plan.requiresSmsConsent)?.recipient || ""
        })
      : existingSmsConsent;
    const customerSignOffIssue = hasActualEstimateTargets
      ? publicCustomerSignOff.createCustomerSignOffIssue({
          requestOrigin,
          channel: deliveryChannel
        })
      : null;
    const now = new Date().toISOString();
    const targetResults = [];
    for (const plan of targetPlans) {
      const targetIdempotencyKey = buildTargetSendIdempotencyKey(idempotencyKey, plan.target);
      const providerResult = await safeSendDelivery(deliveryPipeline, {
        channel: plan.channel,
        recipient: plan.recipient,
        message: plan.requiresSmsConsent ? "" : message,
        job: lookupResult.job,
        idempotencyKey: targetIdempotencyKey,
        customerSignOffUrl: customerSignOffIssue?.signOffUrl || "",
        smsConsentUrl: plan.requiresSmsConsent ? (smsConsentIssue?.consentUrl || smsConsentPageUrl) : "",
        deliveryMode: plan.requiresSmsConsent ? "sms_consent_request" : ""
      });
      targetResults.push(buildDeliveryTargetResult({
        target: plan.target,
        idempotencyKey: targetIdempotencyKey,
        providerResult,
        attemptedAt: now,
        statusOverride: plan.requiresSmsConsent ? "pending_consent" : ""
      }));

      if (
        typeof recordSuccessfulSmsSend === "function"
        && providerResult?.ok
        && String(plan.channel || "").toLowerCase() === "sms"
      ) {
        try {
          await recordSuccessfulSmsSend(orgResolution.orgId, {
            provider: providerResult?.provider || "",
            quantity: 1
          });
        } catch {
          // Metering must not fail the customer-facing send.
        }
      }
    }
    const attemptStatus = summarizeDeliveryRequestStatus(targetResults);
    const providerStatusCode = summarizeDeliveryResponseStatusCode(targetResults, attemptStatus);
    const providerStatus = summarizeDeliveryProviderStatus(targetResults, attemptStatus);
    const providerMessageId = summarizeDeliveryProviderMessageId(targetResults);
    const providerError = summarizeDeliveryError(targetResults, attemptStatus);
    const deliveredMessage = hasConsentRequest && !hasActualEstimateTargets
      ? publicSmsConsent.buildSmsConsentRequestMessage({
          job: lookupResult.job,
          smsConsentUrl: smsConsentIssue?.consentUrl || smsConsentPageUrl
        })
      : message;
    const nextAttempt = {
      idempotencyKey,
      attemptId: createDeliveryAttemptId(jobId, idempotencyKey),
      attemptNumber: retainedAttempts.length + 1,
      attemptedAt: now,
      channel: deliveryChannel,
      recipient: summarizeDeliveryRecipients(deliveryTargets),
      message: deliveredMessage,
      status: attemptStatus,
      provider: summarizeDeliveryProvider(targetResults, attemptStatus),
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error: providerError,
      lastError: providerError,
      targetCount: deliveryTargets.length,
      targets: targetResults
    };
    const nextDelivery = {
      channel: deliveryChannel,
      recipient: summarizeDeliveryRecipients(deliveryTargets),
      message: deliveredMessage,
      status: attemptStatus,
      idempotencyKey,
      attemptCount: retainedAttempts.length + 1,
      firstAttemptAt: existingDelivery?.firstAttemptAt || now,
      lastAttemptAt: now,
      provider: summarizeDeliveryProvider(targetResults, attemptStatus),
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error: providerError,
      lastError: providerError,
      targetCount: deliveryTargets.length,
      targets: targetResults,
      attempts: capRetainedDeliveryAttempts([...retainedAttempts, nextAttempt])
    };
    const nextCustomerSignOff = customerSignOffIssue
      ? publicCustomerSignOff.createCustomerSignOffRecord({
          tokenHash: customerSignOffIssue.tokenHash,
          issuedAt: customerSignOffIssue.issuedAt,
          expiresAt: customerSignOffIssue.expiresAt,
          deliveryChannel
        })
      : publicCustomerSignOff.normalizeCustomerSignOff(lookupResult.job.customerSignOff);

    const saveResult = await getStore().upsert(orgResolution.orgId, {
      ...lookupResult.job,
      ...(nextCustomerSignOff ? { customerSignOff: nextCustomerSignOff } : {}),
      ...(nextSmsConsent ? { smsConsent: nextSmsConsent } : {}),
      delivery: nextDelivery
    });

    if (!saveResult.ok) {
      const responseCustomerSignOff = nextCustomerSignOff
        ? {
            ...nextCustomerSignOff,
            signOffUrl: customerSignOffIssue?.signOffUrl || ""
          }
        : null;
      observability.recordSendCall({ success: false, replayed: false });
      observability.log("warn", "send_delivery_persist_failed", {
        requestId: requestContext?.requestId || "",
        orgId: orgResolution.orgId,
        jobId,
        reason: sanitizeProviderMetricReason(saveResult.error || "send_persist_failed"),
        statusCode: saveResult.status
      });

      writeJson(response, saveResult.status, {
        error: saveResult.error,
        delivery: nextDelivery,
        idempotency: {
          key: idempotencyKey,
          replayed: false
        },
        customerSignOff: responseCustomerSignOff,
        smsConsent: nextSmsConsent ? publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent) : null,
        persistence: saveResult.persistence
      });
      return;
    }

    // "pending_consent" is the correct, expected outcome for a first-contact SMS to an
    // unconsented number, not a delivery failure -- counting it as a failure permanently
    // depresses the send-success SLO on ordinary new-customer acquisition.
    observability.recordSendCall({
      success: attemptStatus === "sent" || attemptStatus === "pending_consent",
      replayed: false
    });

    const responseJob = {
      ...saveResult.job,
      customerSignOff: customerSignOffIssue && saveResult.job.customerSignOff
        ? {
            ...(saveResult.job.customerSignOff || {}),
            signOffUrl: customerSignOffIssue.signOffUrl
          }
        : saveResult.job.customerSignOff
    };
    const responseDelivery = typeof normalizeDelivery === "function"
      ? normalizeDelivery(saveResult.job.delivery || nextDelivery)
      : saveResult.job.delivery || nextDelivery;

    if (attemptStatus !== "sent") {
      writeJson(response, providerStatusCode, {
        error: providerError,
        job: responseJob,
        delivery: responseDelivery,
        idempotency: {
          key: idempotencyKey,
          replayed: false
        },
        customerSignOff: responseJob.customerSignOff,
        smsConsent: nextSmsConsent ? publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent) : null,
        persistence: saveResult.persistence
      });
      return;
    }

    writeJson(response, 200, {
      job: responseJob,
      delivery: responseDelivery,
      idempotency: {
        key: idempotencyKey,
        replayed: false
      },
      customerSignOff: responseJob.customerSignOff,
      smsConsent: nextSmsConsent ? publicSmsConsent.buildPublicSmsConsentView(nextSmsConsent) : null,
      persistence: saveResult.persistence
    });
  }

  function resolveSendIdempotencyKey(request, payload, { jobId, message, targets }) {
    const headerKey = sanitizeString(request.headers["idempotency-key"], 256);
    if (headerKey) {
      return headerKey;
    }

    const payloadKey = sanitizeString(payload?.idempotencyKey, 256);
    if (payloadKey) {
      return payloadKey;
    }

    // Fallback key preserves idempotent behavior for duplicate request bodies even without an explicit key.
    return createHash("sha256")
      .update(`${jobId}|${buildSendTargetSignature(targets)}|${message}`, "utf8")
      .digest("hex")
      .slice(0, 48);
  }

  function normalizeSendTargets(payload) {
    const deliveries = Array.isArray(payload?.deliveries) ? payload.deliveries : [];
    const normalizedDeliveries = deliveries
      .map((delivery) => normalizeSendTarget(delivery))
      .filter(Boolean);

    if (normalizedDeliveries.length > 0) {
      return dedupeSendTargets(normalizedDeliveries);
    }

    const channel = sanitizeString(payload?.channel, 64);
    const recipient = sanitizeString(payload?.recipient, 512);
    if (!channel || !recipient) {
      return [];
    }

    return [{ channel, recipient }];
  }

  function normalizeSendTarget(value) {
    if (!value || typeof value !== "object") {
      return null;
    }

    const channel = sanitizeString(value.channel, 64);
    const recipient = sanitizeString(value.recipient, 512);
    if (!channel || !recipient) {
      return null;
    }

    return { channel, recipient };
  }

  function dedupeSendTargets(targets) {
    const seen = new Set();
    const normalized = [];

    for (const target of targets) {
      const signature = buildSendTargetSignature([target]);
      if (!signature || seen.has(signature)) {
        continue;
      }

      seen.add(signature);
      normalized.push(target);
    }

    return normalized;
  }

  function buildSendTargetSignature(targets) {
    if (!Array.isArray(targets) || targets.length === 0) {
      return "";
    }

    return targets
      .map((target) => {
        const channel = sanitizeString(target?.channel, 64);
        const recipient = sanitizeString(target?.recipient, 512);
        return channel && recipient ? `${channel}:${recipient}` : "";
      })
      .filter(Boolean)
      .sort()
      .join("|");
  }

  function buildDeliveryTargetResult({ target, idempotencyKey, providerResult, attemptedAt, statusOverride }) {
    const ok = Boolean(providerResult?.ok);
    const status = ok
      ? sanitizeString(statusOverride, 64) || "sent"
      : "failed";
    const providerStatusCode = sanitizePositiveInteger(providerResult?.statusCode) || (ok ? 200 : 502);
    const providerStatus = sanitizeString(providerResult?.providerStatus, 64) || (ok ? "sent" : "failed");
    const providerMessageId = sanitizeString(providerResult?.providerMessageId, 256) || "";
    const error = ok && status === "pending_consent"
      ? ""
      : ok
        ? ""
        : sanitizeString(providerResult?.error, 512) || "Delivery send failed";

    return {
      channel: sanitizeString(target?.channel, 64) || "unknown",
      recipient: sanitizeString(target?.recipient, 512) || "",
      status,
      provider: sanitizeString(providerResult?.provider, 64) || "simulated",
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error,
      lastError: error,
      idempotencyKey,
      attemptedAt
    };
  }

  function summarizeDeliveryRequestStatus(targetResults) {
    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return "failed";
    }

    const sentCount = targetResults.filter((item) => item?.status === "sent").length;
    const pendingConsentCount = targetResults.filter((item) => item?.status === "pending_consent").length;
    const failedCount = targetResults.length - sentCount - pendingConsentCount;
    if (sentCount === targetResults.length) {
      return "sent";
    }

    if (failedCount === targetResults.length) {
      return "failed";
    }

    if (pendingConsentCount === targetResults.length) {
      return "pending_consent";
    }

    if (pendingConsentCount > 0 && failedCount > 0) {
      return "partial";
    }

    if (sentCount === 0 && pendingConsentCount > 0) {
      return "pending_consent";
    }

    if (sentCount === 0 && failedCount > 0) {
      return "failed";
    }

    return "partial";
  }

  function summarizeDeliveryProvider(targetResults, status) {
    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return "simulated";
    }

    const providers = targetResults.map((item) => sanitizeString(item?.provider, 64)).filter(Boolean);
    if (providers.length === 0) {
      return "simulated";
    }

    const uniqueProviders = [...new Set(providers)];
    if (uniqueProviders.length === 1) {
      return uniqueProviders[0];
    }

    return "multi";
  }

  function summarizeDeliveryProviderStatus(targetResults, status) {
    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return status === "sent" ? "sent" : "failed";
    }

    if (status === "sent" || status === "pending_consent") {
      return "sent";
    }

    if (status === "partial") {
      return "partial_sent";
    }

    return "failed";
  }

  function summarizeDeliveryResponseStatusCode(targetResults, status) {
    if (status === "sent" || status === "pending_consent" || status === "partial") {
      return 200;
    }

    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return 502;
    }

    for (const item of targetResults) {
      const targetStatus = sanitizeString(item?.status, 64);
      if (targetStatus === "sent" || targetStatus === "pending_consent") {
        continue;
      }

      const providerStatusCode = sanitizePositiveInteger(item?.providerStatusCode);
      if (providerStatusCode) {
        return providerStatusCode;
      }
    }

    return 502;
  }

  function summarizeDeliveryProviderMessageId(targetResults) {
    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return "";
    }

    return targetResults
      .map((item) => sanitizeString(item?.providerMessageId, 256))
      .filter(Boolean)
      .join(", ");
  }

  function summarizeDeliveryError(targetResults, status) {
    if (!Array.isArray(targetResults) || targetResults.length === 0 || status === "sent" || status === "pending_consent") {
      return "";
    }

    const reasons = targetResults
      .filter((item) => item?.status !== "sent")
      .map((item) => {
        const channel = sanitizeString(item?.channel, 64) || "delivery";
        const error = sanitizeString(item?.error || item?.lastError, 512) || "Delivery send failed";
        return `${channel}: ${error}`;
      });

    return reasons.join("; ");
  }

  function summarizeDeliveryRecipients(targetResults) {
    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return "";
    }

    return targetResults
      .map((item) => sanitizeString(item?.recipient, 512))
      .filter(Boolean)
      .join(", ");
  }

  function capRetainedDeliveryAttempts(attempts) {
    if (!Array.isArray(attempts) || attempts.length <= MAX_RETAINED_DELIVERY_ATTEMPTS) {
      return attempts;
    }

    return attempts.slice(attempts.length - MAX_RETAINED_DELIVERY_ATTEMPTS);
  }

  function buildTargetSendIdempotencyKey(baseIdempotencyKey, target) {
    const channel = sanitizeString(target?.channel, 64);
    const recipient = sanitizeString(target?.recipient, 512);
    if (!baseIdempotencyKey || !channel || !recipient) {
      return baseIdempotencyKey;
    }

    return `${baseIdempotencyKey}:${channel}:${recipient}`;
  }

  async function buildApprovedSmsRecipientSet(orgId) {
    const result = await getStore().listByOrg(orgId);
    const usedRecipients = new Set();
    const jobs = Array.isArray(result?.jobs) ? result.jobs : [];

    for (const job of jobs) {
      const smsConsent = typeof publicSmsConsent?.normalizeSmsConsent === "function"
        ? publicSmsConsent.normalizeSmsConsent(job?.smsConsent)
        : job?.smsConsent;
      if (!smsConsent || sanitizeString(smsConsent?.status, 64) !== "approved") {
        continue;
      }

      const recipient = normalizePhoneNumber(
        sanitizeString(smsConsent?.requestedPhone, 128) || sanitizeString(job?.customer?.phone, 128)
      );
      if (recipient) {
        usedRecipients.add(recipient);
      }
    }

    if (smsConsentRegistry && typeof smsConsentRegistry.listByOrg === "function") {
      const registryResult = await smsConsentRegistry.listByOrg(orgId);
      const approvals = Array.isArray(registryResult?.approvals) ? registryResult.approvals : [];
      for (const approval of approvals) {
        const recipient = normalizePhoneNumber(
          sanitizeString(approval?.requestedPhone, 128) || sanitizeString(approval?.phone, 128)
        );
        if (recipient) {
          usedRecipients.add(recipient);
        }
      }
    }

    return usedRecipients;
  }

  function buildSmsConsentPageUrl({ requestOrigin, smsConsentPageBaseUrl }) {
    const fallbackBase = `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/sms-consent`;
    const configuredBase = sanitizeString(smsConsentPageBaseUrl, 2_000) || fallbackBase;

    try {
      return new URL(configuredBase).toString();
    } catch {
      try {
        return new URL(fallbackBase).toString();
      } catch {
        return fallbackBase;
      }
    }
  }

  function createDeliveryAttemptId(jobId, idempotencyKey) {
    return createHash("sha256")
      .update(`${jobId}:${idempotencyKey}`, "utf8")
      .digest("hex")
      .slice(0, 24);
  }

  function findDeliveryAttemptByIdempotencyKey(attempts, idempotencyKey) {
    if (!Array.isArray(attempts) || !idempotencyKey) {
      return null;
    }

    for (const attempt of attempts) {
      const key = sanitizeString(attempt?.idempotencyKey, 256);
      if (key && key === idempotencyKey) {
        return attempt;
      }
    }

    return null;
  }

  function shouldSupersedeConsentGatedAttempt(attempt, { deliveryTargets, approvedSmsRecipients } = {}) {
    const status = (sanitizeString(attempt?.status, 64) || "").toLowerCase();
    if (status !== "pending_consent" && status !== "partial") {
      return false;
    }

    const attemptTargets = Array.isArray(attempt?.targets) ? attempt.targets : [];
    const hadPendingConsentSms = status === "pending_consent"
      || attemptTargets.some((target) => {
        const channel = (sanitizeString(target?.channel, 64) || "").toLowerCase();
        const targetStatus = (sanitizeString(target?.status, 64) || "").toLowerCase();
        return channel === "sms" && targetStatus === "pending_consent";
      });
    if (!hadPendingConsentSms) {
      return false;
    }

    const smsTargets = (Array.isArray(deliveryTargets) ? deliveryTargets : []).filter((target) => {
      return (sanitizeString(target?.channel, 64) || "").toLowerCase() === "sms";
    });
    if (smsTargets.length === 0) {
      return false;
    }

    const approvedSet = approvedSmsRecipients instanceof Set ? approvedSmsRecipients : new Set();
    return smsTargets.every((target) => {
      const phone = normalizePhoneNumber(sanitizeString(target?.recipient, 512) || "");
      return Boolean(phone && approvedSet.has(phone));
    });
  }

  function resolveDeliveryAttemptResponseStatus(attempt) {
    const status = (sanitizeString(attempt?.status, 64) || "").toLowerCase();
    if (status === "failed" || status === "partial") {
      return sanitizePositiveInteger(attempt?.providerStatusCode) || 502;
    }

    return 200;
  }

  function safeSendDelivery(currentDeliveryPipeline, request) {
    if (!currentDeliveryPipeline || typeof currentDeliveryPipeline.send !== "function") {
      return Promise.resolve({
        ok: false,
        provider: request.channel === "sms" ? "twilio" : request.channel === "email" ? "resend" : "simulated",
        channel: request.channel,
        statusCode: 503,
        error: "Delivery pipeline is unavailable",
        providerStatus: "unavailable",
        providerMessageId: ""
      });
    }

    return currentDeliveryPipeline.send(request).catch((error) => ({
      ok: false,
      provider: request.channel === "sms" ? "twilio" : request.channel === "email" ? "resend" : "simulated",
      channel: request.channel,
      statusCode: 503,
      error: sanitizeString(error?.message, 512) || "Delivery send failed",
      providerStatus: "exception",
      providerMessageId: ""
    }));
  }

  function normalizePhoneNumber(value) {
    const digits = sanitizeString(value, 128)?.replace(/\D+/g, "") || "";
    if (digits.length === 11 && digits.startsWith("1")) {
      return digits.slice(1);
    }

    return digits;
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

  return {
    parseJobSendRoute,
    handleJobSendRequest
  };
}
