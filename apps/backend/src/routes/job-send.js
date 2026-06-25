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

    const channel = sanitizeString(payload?.channel, 64);
    const recipient = sanitizeString(payload?.recipient, 512);
    const message = sanitizeString(payload?.message, 4_000) || "";

    if (!channel || !recipient) {
      writeJson(response, 422, {
        error: "Send request requires channel and recipient"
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

    const idempotencyKey = resolveSendIdempotencyKey(request, payload, {
      jobId,
      channel,
      recipient,
      message
    });
    const existingDelivery = typeof normalizeDelivery === "function"
      ? normalizeDelivery(lookupResult.job.delivery)
      : lookupResult.job.delivery || null;
    const existingAttempts = Array.isArray(existingDelivery?.attempts) ? existingDelivery.attempts : [];
    const existingAttempt = findDeliveryAttemptByIdempotencyKey(existingAttempts, idempotencyKey);
    if (existingAttempt) {
      const replayStatus = resolveDeliveryAttemptResponseStatus(existingAttempt);
      observability.recordSendCall({ success: replayStatus < 400, replayed: true });

      const replayBody = {
        job: lookupResult.job,
        delivery: lookupResult.job.delivery || null,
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

    const customerSignOffIssue = publicCustomerSignOff.createCustomerSignOffIssue({
      requestOrigin: resolveRequestOrigin(request),
      channel
    });
    const now = new Date().toISOString();
    const providerResult = await safeSendDelivery(deliveryPipeline, {
      channel,
      recipient,
      message,
      job: lookupResult.job,
      idempotencyKey,
      customerSignOffUrl: customerSignOffIssue.signOffUrl
    });
    const attemptStatus = providerResult.ok ? "sent" : "failed";
    const providerStatusCode = sanitizePositiveInteger(providerResult.statusCode) || (providerResult.ok ? 200 : 502);
    const providerStatus = sanitizeString(providerResult.providerStatus, 64) || (providerResult.ok ? "sent" : "failed");
    const providerMessageId = sanitizeString(providerResult.providerMessageId, 256) || "";
    const providerError = providerResult.ok ? "" : sanitizeString(providerResult.error, 512) || "Delivery send failed";
    const nextAttempt = {
      idempotencyKey,
      attemptId: createDeliveryAttemptId(jobId, idempotencyKey),
      attemptNumber: existingAttempts.length + 1,
      attemptedAt: now,
      channel,
      recipient,
      message,
      status: attemptStatus,
      provider: sanitizeString(providerResult.provider, 64) || "simulated",
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error: providerError,
      lastError: providerError
    };
    const nextDelivery = {
      channel,
      recipient,
      message,
      status: attemptStatus,
      idempotencyKey,
      attemptCount: existingAttempts.length + 1,
      firstAttemptAt: existingDelivery?.firstAttemptAt || now,
      lastAttemptAt: now,
      provider: sanitizeString(providerResult.provider, 64) || "simulated",
      providerStatusCode,
      providerStatus,
      providerMessageId,
      error: providerError,
      lastError: providerError,
      attempts: [...existingAttempts, nextAttempt]
    };
    const nextCustomerSignOff = publicCustomerSignOff.createCustomerSignOffRecord({
      tokenHash: customerSignOffIssue.tokenHash,
      issuedAt: customerSignOffIssue.issuedAt,
      expiresAt: customerSignOffIssue.expiresAt,
      deliveryChannel: channel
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

    observability.recordSendCall({ success: providerResult.ok, replayed: false });

    const responseJob = {
      ...saveResult.job,
      customerSignOff: {
        ...(saveResult.job.customerSignOff || {}),
        signOffUrl: customerSignOffIssue.signOffUrl
      }
    };

    if (!providerResult.ok) {
      writeJson(response, providerStatusCode, {
        error: providerError,
        job: responseJob,
        delivery: saveResult.job.delivery || nextDelivery,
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
      delivery: saveResult.job.delivery || null,
      idempotency: {
        key: idempotencyKey,
        replayed: false
      },
      customerSignOff: responseJob.customerSignOff,
      persistence: saveResult.persistence
    });
  }

  function resolveSendIdempotencyKey(request, payload, { jobId, channel, recipient, message }) {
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
      .update(`${jobId}|${channel}|${recipient}|${message}`, "utf8")
      .digest("hex")
      .slice(0, 48);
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
    if (status === "failed") {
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
