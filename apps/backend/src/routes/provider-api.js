export function createProviderApiRouteSupport({
  authenticate,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  providerPipeline,
  providerRequestLimiter,
  observability,
  sanitizeString,
  sanitizeProviderMetricReason,
  ProviderRequestError,
  tokenMap,
  sessionStore,
  assertOrgEntitled = null,
  reserveVoiceEstimate = null,
  releaseVoiceEstimate = null
} = {}) {
  function parseProviderApiRoute(pathname) {
    if (pathname === "/api/providers/transcribe") {
      return { action: "transcribe" };
    }

    if (pathname === "/api/providers/extract") {
      return { action: "extract" };
    }

    return null;
  }

  async function handleProviderRequest(request, response, { action, requestContext } = {}) {
    if (action === "transcribe") {
      await handleProviderTranscriptionRequest(request, response, { requestContext });
      return;
    }

    if (action === "extract") {
      await handleProviderExtractionRequest(request, response, { requestContext });
    }
  }

  async function handleProviderTranscriptionRequest(request, response, { requestContext } = {}) {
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

    if (typeof assertOrgEntitled === "function") {
      const entitlement = await assertOrgEntitled(request, { feature: "providers" });
      if (!entitlement.ok) {
        writeJson(response, entitlement.status || 402, entitlement.body || { error: "Billing entitlement denied" });
        return;
      }
    }

    // Check the rate limit before reading the request body: readJsonBody buffers up
    // to the full body-size limit, so checking after the read means the limiter
    // does nothing to protect against a payload flood. Record the rejection too —
    // previously a 429 here was invisible in /metrics.
    const providerStartedAt = observability.startTimer();
    if (!providerRequestLimiter.allow({ orgId: orgResolution.orgId, capability: "transcription" })) {
      observability.recordProviderCall({
        capability: "transcription",
        usedFallback: false,
        success: false,
        reason: sanitizeProviderMetricReason("provider_rate_limited"),
        source: "rate_limiter",
        durationMs: observability.elapsedMs(providerStartedAt)
      });
      writeJson(response, 429, {
        error: "Provider transcription rate limit exceeded"
      });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    try {
      const result = await providerPipeline.transcribe({
        transcript: payload?.transcript,
        audioBase64: payload?.audioBase64,
        mimeType: payload?.mimeType,
        orgId: orgResolution.orgId
      });

      observability.recordProviderCall({
        capability: "transcription",
        usedFallback: Boolean(result?.meta?.usedFallback),
        success: true,
        reason: sanitizeProviderMetricReason(result?.meta?.reason || "validated_provider_output"),
        source: sanitizeProviderMetricSource(result?.meta?.source || "provider"),
        durationMs: observability.elapsedMs(providerStartedAt)
      });

      writeJson(response, 200, result);
    } catch (error) {
      const reason = providerMetricReasonFromError(error);
      observability.recordProviderCall({
        capability: "transcription",
        usedFallback: false,
        success: false,
        reason,
        source: "provider_error",
        durationMs: observability.elapsedMs(providerStartedAt)
      });

      observability.log("warn", "provider_transcription_failed", {
        requestId: requestContext?.requestId || "",
        orgId: orgResolution.orgId,
        reason,
        statusCode: error instanceof ProviderRequestError ? error.statusCode : 502
      });

      handleProviderError(response, error);
    }
  }

  async function handleProviderExtractionRequest(request, response, { requestContext } = {}) {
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

    if (typeof assertOrgEntitled === "function") {
      const entitlement = await assertOrgEntitled(request, { feature: "providers" });
      if (!entitlement.ok) {
        writeJson(response, entitlement.status || 402, entitlement.body || { error: "Billing entitlement denied" });
        return;
      }
    }

    // See the transcription handler above: check the limiter before buffering the
    // body, and record a rejection so throttling shows up in /metrics.
    const providerStartedAt = observability.startTimer();
    if (!providerRequestLimiter.allow({ orgId: orgResolution.orgId, capability: "extraction" })) {
      observability.recordProviderCall({
        capability: "extraction",
        usedFallback: false,
        success: false,
        reason: sanitizeProviderMetricReason("provider_rate_limited"),
        source: "rate_limiter",
        durationMs: observability.elapsedMs(providerStartedAt)
      });
      writeJson(response, 429, {
        error: "Provider extraction rate limit exceeded"
      });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    // Reserve after the body parses so a bad payload does not spend the
    // free-tier allowance. Release if extraction throws so a provider failure
    // is not billed as a voice estimate.
    let voiceReserved = false;
    if (typeof reserveVoiceEstimate === "function") {
      const reservation = await reserveVoiceEstimate(request);
      if (!reservation?.ok) {
        writeJson(
          response,
          reservation?.status || 402,
          reservation?.body || { error: "Voice estimate limit reached", code: "voice_estimate_limit_reached" }
        );
        return;
      }
      voiceReserved = true;
    }

    try {
      const result = await providerPipeline.extract({
        job: payload?.job,
        transcript: payload?.transcript,
        orgId: orgResolution.orgId
      });

      observability.recordProviderCall({
        capability: "extraction",
        usedFallback: Boolean(result?.meta?.usedFallback),
        success: true,
        reason: sanitizeProviderMetricReason(result?.meta?.reason || "validated_provider_output"),
        source: sanitizeProviderMetricSource(result?.meta?.source || "provider"),
        durationMs: observability.elapsedMs(providerStartedAt)
      });

      writeJson(response, 200, result);
    } catch (error) {
      if (voiceReserved && typeof releaseVoiceEstimate === "function") {
        try {
          await releaseVoiceEstimate(request);
        } catch {
          // Keep the provider failure as the response. The allowance can be
          // off by one until the next month if the release itself fails.
        }
      }
      const reason = providerMetricReasonFromError(error);
      observability.recordProviderCall({
        capability: "extraction",
        usedFallback: false,
        success: false,
        reason,
        source: "provider_error",
        durationMs: observability.elapsedMs(providerStartedAt)
      });

      observability.log("warn", "provider_extraction_failed", {
        requestId: requestContext?.requestId || "",
        orgId: orgResolution.orgId,
        reason,
        statusCode: error instanceof ProviderRequestError ? error.statusCode : 502
      });

      handleProviderError(response, error);
    }
  }

  function handleProviderError(response, error) {
    if (error instanceof ProviderRequestError) {
      writeJson(response, error.statusCode, {
        error: sanitizeString(error.message, 240) || "Provider request failed"
      });
      return;
    }

    writeJson(response, 502, {
      error: "Provider request failed",
      detail: sanitizeString(error?.message, 240) || "unknown"
    });
  }

  function providerMetricReasonFromError(error) {
    if (error instanceof ProviderRequestError) {
      return sanitizeProviderMetricReason(error.message || `provider_http_${error.statusCode}`);
    }

    return sanitizeProviderMetricReason(error?.message || "provider_request_failed");
  }

  function sanitizeProviderMetricSource(value) {
    const normalized = (sanitizeString(value, 80) || "")
      .toLowerCase()
      .replace(/\s+/g, "_")
      .replace(/[^a-z0-9_:/-]/g, "")
      .slice(0, 80);

    return normalized || "unknown";
  }

  return {
    parseProviderApiRoute,
    handleProviderRequest
  };
}
