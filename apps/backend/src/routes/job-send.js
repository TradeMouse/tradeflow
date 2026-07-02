import { createHash } from "node:crypto";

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
  deliveryPipeline,
  observability,
  sanitizeProviderMetricReason,
  normalizeDelivery,
  persistenceStrictMode = false,
  tokenMap,
  sessionStore
} = {}) {
  function parseJobSendRoute(pathname) {
    const match = /^\/api\/jobs\/([^/]+)\/send$/.exec(pathname);
    if (!match) {
      return null;
    }

    return {
      jobId: decodeURIComponent(match[1])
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
    const existingAttempt = findDeliveryAttemptByIdempotencyKey(existingAttempts, idempotencyKey);
    if (existingAttempt) {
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

    const deliveryChannel = deliveryTargets.length === 1 ? deliveryTargets[0].channel : "multi";
    const customerSignOffIssue = publicCustomerSignOff.createCustomerSignOffIssue({
      requestOrigin: resolveRequestOrigin(request),
      channel: deliveryChannel
    });
    const now = new Date().toISOString();
    const targetResults = [];
    for (const target of deliveryTargets) {
      const targetIdempotencyKey = buildTargetSendIdempotencyKey(idempotencyKey, target);
      const providerResult = await safeSendDelivery(deliveryPipeline, {
        channel: target.channel,
        recipient: target.recipient,
        message,
        job: lookupResult.job,
        idempotencyKey: targetIdempotencyKey,
        customerSignOffUrl: customerSignOffIssue.signOffUrl
      });
      targetResults.push(buildDeliveryTargetResult({
        target,
        idempotencyKey: targetIdempotencyKey,
        providerResult,
        attemptedAt: now
      }));
    }
    const attemptStatus = summarizeDeliveryRequestStatus(targetResults);
    const providerStatusCode = attemptStatus === "sent" ? 200 : 502;
    const providerStatus = summarizeDeliveryProviderStatus(targetResults, attemptStatus);
    const providerMessageId = summarizeDeliveryProviderMessageId(targetResults);
    const providerError = summarizeDeliveryError(targetResults, attemptStatus);
    const nextAttempt = {
      idempotencyKey,
      attemptId: createDeliveryAttemptId(jobId, idempotencyKey),
      attemptNumber: existingAttempts.length + 1,
      attemptedAt: now,
      channel: deliveryChannel,
      recipient: summarizeDeliveryRecipients(deliveryTargets),
      message,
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
      message,
      status: attemptStatus,
      idempotencyKey,
      attemptCount: existingAttempts.length + 1,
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
      attempts: [...existingAttempts, nextAttempt]
    };
    const nextCustomerSignOff = publicCustomerSignOff.createCustomerSignOffRecord({
      tokenHash: customerSignOffIssue.tokenHash,
      issuedAt: customerSignOffIssue.issuedAt,
      expiresAt: customerSignOffIssue.expiresAt,
      deliveryChannel
    });

    const saveResult = await getStore().upsert(orgResolution.orgId, {
      ...lookupResult.job,
      customerSignOff: nextCustomerSignOff,
      delivery: nextDelivery
    });

    if (!saveResult.ok) {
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
        customerSignOff: {
          ...nextCustomerSignOff,
          signOffUrl: customerSignOffIssue.signOffUrl
        },
        persistence: saveResult.persistence
      });
      return;
    }

    observability.recordSendCall({ success: attemptStatus === "sent", replayed: false });

    const responseJob = {
      ...saveResult.job,
      customerSignOff: {
        ...(saveResult.job.customerSignOff || {}),
        signOffUrl: customerSignOffIssue.signOffUrl
      }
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
      .update(`${jobId}|${buildDeliveryTargetSignature(targets)}|${message}`, "utf8")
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

  function buildDeliveryTargetResult({ target, idempotencyKey, providerResult, attemptedAt }) {
    const ok = Boolean(providerResult?.ok);
    const status = ok ? "sent" : "failed";
    const providerStatusCode = sanitizePositiveInteger(providerResult?.statusCode) || (ok ? 200 : 502);
    const providerStatus = sanitizeString(providerResult?.providerStatus, 64) || (ok ? "sent" : "failed");
    const providerMessageId = sanitizeString(providerResult?.providerMessageId, 256) || "";
    const error = ok ? "" : sanitizeString(providerResult?.error, 512) || "Delivery send failed";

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
    if (sentCount === targetResults.length) {
      return "sent";
    }

    if (sentCount === 0) {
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

    return status === "sent" ? "multi" : "multi";
  }

  function summarizeDeliveryProviderStatus(targetResults, status) {
    if (!Array.isArray(targetResults) || targetResults.length === 0) {
      return status === "sent" ? "sent" : "failed";
    }

    if (status === "sent") {
      return "sent";
    }

    if (status === "partial") {
      return "partial_sent";
    }

    return "failed";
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
    if (!Array.isArray(targetResults) || targetResults.length === 0 || status === "sent") {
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

  function buildTargetSendIdempotencyKey(baseIdempotencyKey, target) {
    const channel = sanitizeString(target?.channel, 64);
    const recipient = sanitizeString(target?.recipient, 512);
    if (!baseIdempotencyKey || !channel || !recipient) {
      return baseIdempotencyKey;
    }

    return `${baseIdempotencyKey}:${channel}:${recipient}`;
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

    return currentDeliveryPipeline.send(request);
  }

  return {
    parseJobSendRoute,
    handleJobSendRequest
  };
}
