import assert from "node:assert/strict";
import test from "node:test";

import { createJobSendRouteSupport } from "../apps/backend/src/routes/job-send.js";

function buildApprovedJob(overrides = {}) {
  return {
    id: "job-route-email-fallback",
    status: "approved",
    customer: {
      name: "Alex Rivera",
      phone: "+15550001111",
      email: "customer@example.com",
      address: "10 Oak Street"
    },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }],
    recommendedFollowUp: "Check pressure next visit",
    ...overrides
  };
}

function createRouteHarness(options = {}) {
  const sendCalls = [];
  let capturedResponse = null;

  const auth = options.auth || {
    ok: true,
    principal: { orgId: "org-demo", userId: "user-dev" }
  };
  const orgResolution = options.orgResolution || {
    ok: true,
    orgId: "org-demo"
  };
  const job = options.job || buildApprovedJob();
  const lookupJob = Object.prototype.hasOwnProperty.call(options, "lookupJob")
    ? options.lookupJob
    : job;
  const lookupPersistence = options.lookupPersistence || {
    persisted: true,
    degraded: false
  };
  const body = Object.prototype.hasOwnProperty.call(options, "body")
    ? options.body
    : {
        deliveries: [
          { channel: "sms", recipient: "+15550001111" },
          { channel: "email", recipient: "customer@example.com" }
        ],
        message: "Approved estimate attached."
      };
  const readJsonBody = options.readJsonBody || (async () => body);
  const storeListJobs = options.storeListJobs || [];
  const normalizeDelivery = options.normalizeDelivery || ((value) => value);
  const sanitizeString = (value, maxLength) => {
    if (typeof value === "string") {
      return value.trim().slice(0, maxLength);
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value).slice(0, maxLength);
    }
    return null;
  };
  const sanitizePositiveInteger = (value) => {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : null;
  };
  const defaultDeliveryResponse = (request) => ({
    ok: true,
    provider: request.channel === "sms" ? "twilio" : request.channel === "email" ? "resend" : "simulated",
    channel: request.channel,
    statusCode: 202,
    providerStatus: "sent",
    providerMessageId: `${request.channel}-123`
  });

  const deliveryPipeline = options.deliveryPipeline === undefined
    ? {
        async send(request) {
          sendCalls.push(request);
          return options.deliveryResponse ? options.deliveryResponse(request) : defaultDeliveryResponse(request);
        }
      }
    : options.deliveryPipeline === null
      ? null
      : {
          async send(request) {
            sendCalls.push(request);
            return options.deliveryPipeline.send(request);
          }
        };

  const publicCustomerSignOff = options.publicCustomerSignOff || {
    createCustomerSignOffIssue: () => ({
      tokenHash: "signoff-hash",
      issuedAt: "2026-07-14T20:00:00.000Z",
      expiresAt: "2026-07-14T21:00:00.000Z",
      signOffUrl: "https://customer.tradeflow.test/signoff?token=signoff-token"
    }),
    createCustomerSignOffRecord: () => ({
      status: "pending",
      tokenHash: "signoff-hash",
      issuedAt: "2026-07-14T20:00:00.000Z",
      expiresAt: "2026-07-14T21:00:00.000Z",
      signOffUrl: "https://customer.tradeflow.test/signoff?token=signoff-token"
    }),
    normalizeCustomerSignOff: () => null
  };

  const publicSmsConsent = options.publicSmsConsent || {
    normalizeSmsConsent: (value) => value || null,
    createSmsConsentIssue: () => ({
      tokenHash: "sms-consent-hash",
      issuedAt: "2026-07-14T20:00:00.000Z",
      expiresAt: "2026-07-14T21:00:00.000Z",
      consentUrl: "https://tradeflow.test/sms-consent?token=sms-consent-token"
    }),
    createSmsConsentRecord: () => ({
      status: "requested",
      requestedPhone: "+15550001111"
    }),
    buildPublicSmsConsentView: (value) => value,
    buildSmsConsentRequestMessage: () => "consent-request"
  };

  const route = createJobSendRouteSupport({
    authenticate: () => auth,
    resolveRequestOrg: () => orgResolution,
    readJsonBody,
    writeJson: (_response, status, responseBody) => {
      capturedResponse = { status, body: responseBody };
    },
    getStore: () => ({
      async findByOrgAndId() {
        return {
          job: lookupJob,
          persistence: lookupPersistence
        };
      },
      async upsert(orgId, nextJob) {
        if (typeof options.upsert === "function") {
          return options.upsert(orgId, nextJob);
        }

        return {
          ok: true,
          job: nextJob,
          persistence: {
            persisted: true,
            degraded: false
          }
        };
      },
      async listByOrg() {
        return {
          jobs: storeListJobs
        };
      }
    }),
    sanitizeString,
    sanitizePositiveInteger,
    resolveRequestOrigin: options.resolveRequestOrigin || (() => "https://app.tradeflow.test"),
    publicCustomerSignOff,
    publicSmsConsent,
    smsConsentRegistry: options.smsConsentRegistry || {
      async listByOrg() {
        return {
          approvals: []
        };
      }
    },
    deliveryPipeline,
    observability: options.observability || {
      recordSendCall() {},
      log() {}
    },
    sanitizeProviderMetricReason: options.sanitizeProviderMetricReason || ((value) => value),
    normalizeDelivery,
    smsConsentPageBaseUrl: options.smsConsentPageBaseUrl || "https://tradeflow.test/sms-consent",
    persistenceStrictMode: options.persistenceStrictMode || false,
    tokenMap: options.tokenMap || new Map(),
    sessionStore: options.sessionStore || {
      resolveAccessToken: () => auth
    }
  });

  const request = {
    method: options.method || "POST",
    headers: {
      authorization: "Bearer dev-local-token",
      "x-tradeflow-org": "org-demo",
      "idempotency-key": "route-email-fallback",
      ...(options.headers || {})
    }
  };

  return {
    route,
    request,
    job,
    sendCalls,
    get response() {
      return capturedResponse;
    }
  };
}

test("job send continues to email when an sms target throws during send", async () => {
  const harness = createRouteHarness({
    deliveryPipeline: {
      async send(request) {
        if (request.channel === "sms") {
          throw new Error("sms provider exploded");
        }

        return {
          ok: true,
          provider: "resend",
          channel: "email",
          statusCode: 202,
          providerStatus: "sent",
          providerMessageId: "email-123"
        };
      }
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-1"
      }
    }
  );

  assert.equal(harness.sendCalls.length, 2);
  assert.deepEqual(harness.sendCalls.map((call) => call.channel), ["sms", "email"]);
  assert.equal(harness.response?.status, 200);
  assert.equal(harness.response?.body?.delivery?.status, "partial");
  assert.equal(harness.response?.body?.delivery?.targets?.[0]?.status, "failed");
  assert.equal(harness.response?.body?.delivery?.targets?.[1]?.status, "sent");
  assert.equal(harness.response?.body?.job?.customerSignOff?.status, "pending");
  assert.equal(harness.response?.body?.smsConsent?.status, "requested");
});

test("job send rejects non-POST methods", async () => {
  const harness = createRouteHarness({
    method: "GET"
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-2"
      }
    }
  );

  assert.equal(harness.response?.status, 405);
  assert.equal(harness.response?.body?.error, "Method not allowed");
  assert.equal(harness.sendCalls.length, 0);
});

test("job send rejects requests without deliveries or a single channel recipient", async () => {
  const harness = createRouteHarness({
    body: {
      message: "Missing channel and recipient"
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-3"
      }
    }
  );

  assert.equal(harness.response?.status, 422);
  assert.equal(
    harness.response?.body?.error,
    "Send request requires channel and recipient or deliveries"
  );
  assert.equal(harness.sendCalls.length, 0);
});

test("job send rejects incomplete deliveries arrays that normalize to empty", async () => {
  const harness = createRouteHarness({
    body: {
      deliveries: [
        { channel: "sms" },
        { recipient: "customer@example.com" },
        null
      ],
      message: "No valid targets"
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-3b"
      }
    }
  );

  assert.equal(harness.response?.status, 422);
  assert.equal(
    harness.response?.body?.error,
    "Send request requires channel and recipient or deliveries"
  );
  assert.equal(harness.sendCalls.length, 0);
});

test("job send returns 404 when the job cannot be found", async () => {
  const harness = createRouteHarness({
    lookupJob: null,
    lookupPersistence: {
      persisted: true,
      degraded: false,
      reason: "not_found"
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: "missing-job",
      requestContext: {
        requestId: "request-4"
      }
    }
  );

  assert.equal(harness.response?.status, 404);
  assert.equal(harness.response?.body?.error, "Job not found");
  assert.deepEqual(harness.response?.body?.persistence, {
    persisted: true,
    degraded: false,
    reason: "not_found"
  });
  assert.equal(harness.sendCalls.length, 0);
});

test("job send returns 409 when the job is not approved", async () => {
  const harness = createRouteHarness({
    job: buildApprovedJob({
      id: "job-route-pending",
      status: "draft"
    }),
    lookupPersistence: {
      persisted: true,
      degraded: false
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-5"
      }
    }
  );

  assert.equal(harness.response?.status, 409);
  assert.equal(
    harness.response?.body?.error,
    "Job must be approved before send (current status: draft)"
  );
  assert.deepEqual(harness.response?.body?.persistence, {
    persisted: true,
    degraded: false
  });
  assert.equal(harness.sendCalls.length, 0);
});

test("job send blocks delivery when strict persistence is degraded", async () => {
  const sendMetrics = [];
  const logEvents = [];
  const harness = createRouteHarness({
    persistenceStrictMode: true,
    lookupPersistence: {
      persisted: false,
      degraded: true,
      reason: "file_read_failed"
    },
    observability: {
      recordSendCall(metric) {
        sendMetrics.push(metric);
      },
      log(level, event, details) {
        logEvents.push({ level, event, details });
      }
    },
    sanitizeProviderMetricReason: (value) => `sanitized:${value}`
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-6"
      }
    }
  );

  assert.equal(harness.response?.status, 503);
  assert.equal(
    harness.response?.body?.error,
    "Persistent job storage is degraded; send blocked before delivery."
  );
  assert.deepEqual(harness.response?.body?.persistence, {
    persisted: false,
    degraded: true,
    reason: "file_read_failed"
  });
  assert.deepEqual(sendMetrics, [{ success: false, replayed: false }]);
  assert.equal(logEvents.length, 1);
  assert.equal(logEvents[0]?.level, "warn");
  assert.equal(logEvents[0]?.event, "send_delivery_persist_failed");
  assert.equal(logEvents[0]?.details?.reason, "sanitized:file_read_failed");
  assert.equal(logEvents[0]?.details?.statusCode, 503);
  assert.equal(harness.sendCalls.length, 0);
});

test("job send replays an existing failed attempt without calling providers", async () => {
  const sendMetrics = [];
  const priorDelivery = {
    status: "failed",
    attempts: [
      {
        idempotencyKey: "route-email-fallback",
        status: "failed",
        providerStatusCode: 502,
        error: "prior failure",
        lastError: "prior failure"
      }
    ]
  };
  const harness = createRouteHarness({
    job: buildApprovedJob({
      delivery: priorDelivery
    }),
    observability: {
      recordSendCall(metric) {
        sendMetrics.push(metric);
      },
      log() {}
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-7"
      }
    }
  );

  assert.equal(harness.response?.status, 502);
  assert.equal(harness.response?.body?.idempotency?.key, "route-email-fallback");
  assert.equal(harness.response?.body?.idempotency?.replayed, true);
  assert.equal(harness.response?.body?.error, "prior failure");
  assert.deepEqual(harness.response?.body?.delivery, priorDelivery);
  assert.equal(harness.response?.body?.job?.id, harness.job.id);
  assert.deepEqual(sendMetrics, [{ success: false, replayed: true }]);
  assert.equal(harness.sendCalls.length, 0);
});

test("job send replays an existing successful attempt without calling providers", async () => {
  const sendMetrics = [];
  const priorDelivery = {
    status: "sent",
    attempts: [
      {
        idempotencyKey: "route-email-fallback",
        status: "sent",
        providerStatusCode: 200,
        error: "",
        lastError: ""
      }
    ]
  };
  const harness = createRouteHarness({
    job: buildApprovedJob({
      delivery: priorDelivery
    }),
    observability: {
      recordSendCall(metric) {
        sendMetrics.push(metric);
      },
      log() {}
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-7b"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  assert.equal(harness.response?.body?.idempotency?.key, "route-email-fallback");
  assert.equal(harness.response?.body?.idempotency?.replayed, true);
  assert.equal(harness.response?.body?.error, undefined);
  assert.deepEqual(harness.response?.body?.delivery, priorDelivery);
  assert.deepEqual(sendMetrics, [{ success: true, replayed: true }]);
  assert.equal(harness.sendCalls.length, 0);
});

test("job send marks consent-only sms deliveries as pending consent", async () => {
  const sendMetrics = [];
  const harness = createRouteHarness({
    body: {
      deliveries: [
        { channel: "sms", recipient: "+15550002222" }
      ],
      message: "Estimate ready"
    },
    observability: {
      recordSendCall(metric) {
        sendMetrics.push(metric);
      },
      log() {}
    },
    storeListJobs: [
      {
        id: "approved-prior-job",
        smsConsent: {
          status: "approved",
          requestedPhone: "+15550003333"
        }
      }
    ],
    smsConsentRegistry: {
      async listByOrg() {
        return {
          approvals: [
            {
              requestedPhone: "+15550004444"
            }
          ]
        };
      }
    },
    smsConsentPageBaseUrl: "not a valid url",
    publicSmsConsent: {
      normalizeSmsConsent: (value) => value || null,
      createSmsConsentIssue: () => ({
        tokenHash: "sms-consent-hash",
        issuedAt: "2026-07-14T20:00:00.000Z",
        expiresAt: "2026-07-14T21:00:00.000Z"
      }),
      createSmsConsentRecord: () => ({
        status: "requested",
        requestedPhone: "+15550002222"
      }),
      buildPublicSmsConsentView: (value) => value,
      buildSmsConsentRequestMessage: () => "consent-request"
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-8"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  assert.equal(harness.response?.body?.delivery?.status, "pending_consent");
  assert.equal(harness.response?.body?.delivery?.targets?.[0]?.status, "pending_consent");
  assert.equal(harness.response?.body?.smsConsent?.status, "requested");
  assert.equal(harness.sendCalls.length, 1);
  assert.equal(harness.sendCalls[0]?.smsConsentUrl, "https://app.tradeflow.test/sms-consent");
  // A first-contact consent request is healthy, expected behavior, not a send failure.
  assert.deepEqual(sendMetrics, [{ success: true, replayed: false }]);
});

test("job send still gates consent for an sms recipient with no extractable digits", async () => {
  // Regression check: requiresSmsConsent used to be
  // `isSms && normalizedPhone && !approved`, which is falsy (and therefore skips
  // consent entirely) whenever normalizedPhone is "" — exactly what happens for a
  // typo'd or garbage recipient string. The gate must require consent for any
  // unapproved sms target, not just ones that happen to normalize to a phone.
  const harness = createRouteHarness({
    body: {
      deliveries: [
        { channel: "sms", recipient: "not-a-number" }
      ],
      message: "Estimate ready"
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-7c"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  assert.equal(harness.response?.body?.delivery?.status, "pending_consent");
  assert.equal(harness.response?.body?.delivery?.targets?.[0]?.status, "pending_consent");
  assert.equal(harness.response?.body?.smsConsent?.status, "requested");
  assert.equal(harness.sendCalls.length, 1);
  assert.equal(harness.sendCalls[0]?.deliveryMode, "sms_consent_request");
});

test("job send supersedes pending_consent after the sms recipient is approved", async () => {
  const sendMetrics = [];
  const priorDelivery = {
    status: "pending_consent",
    firstAttemptAt: "2026-07-14T19:00:00.000Z",
    attempts: [
      {
        idempotencyKey: "route-email-fallback",
        status: "pending_consent",
        providerStatusCode: 200,
        error: "",
        lastError: "",
        targets: [
          {
            channel: "sms",
            recipient: "+15550005555",
            status: "pending_consent"
          }
        ]
      }
    ]
  };
  const harness = createRouteHarness({
    body: {
      deliveries: [
        { channel: "sms", recipient: "+15550005555" }
      ],
      message: "Estimate ready after consent"
    },
    job: buildApprovedJob({
      customer: {
        name: "Alex Rivera",
        phone: "+15550005555",
        email: "customer@example.com",
        address: "10 Oak Street"
      },
      delivery: priorDelivery,
      smsConsent: {
        status: "requested",
        requestedPhone: "+15550005555"
      }
    }),
    smsConsentRegistry: {
      async listByOrg() {
        return {
          approvals: [
            {
              requestedPhone: "+15550005555"
            }
          ]
        };
      }
    },
    observability: {
      recordSendCall(metric) {
        sendMetrics.push(metric);
      },
      log() {}
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-9"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  assert.equal(harness.response?.body?.idempotency?.key, "route-email-fallback");
  assert.equal(harness.response?.body?.idempotency?.replayed, false);
  assert.equal(harness.response?.body?.delivery?.status, "sent");
  assert.equal(harness.response?.body?.delivery?.attempts?.length, 1);
  assert.equal(harness.response?.body?.delivery?.attempts?.[0]?.status, "sent");
  assert.equal(harness.response?.body?.delivery?.targets?.[0]?.status, "sent");
  assert.equal(harness.sendCalls.length, 1);
  assert.equal(harness.sendCalls[0]?.channel, "sms");
  assert.equal(harness.sendCalls[0]?.deliveryMode || "", "");
  assert.equal(harness.sendCalls[0]?.customerSignOffUrl.includes("signoff"), true);
  assert.deepEqual(sendMetrics, [{ success: true, replayed: false }]);
});

test("job send still replays pending_consent when the sms recipient is not approved yet", async () => {
  const sendMetrics = [];
  const priorDelivery = {
    status: "pending_consent",
    attempts: [
      {
        idempotencyKey: "route-email-fallback",
        status: "pending_consent",
        providerStatusCode: 200,
        error: "",
        lastError: "",
        targets: [
          {
            channel: "sms",
            recipient: "+15550006666",
            status: "pending_consent"
          }
        ]
      }
    ]
  };
  const harness = createRouteHarness({
    body: {
      deliveries: [
        { channel: "sms", recipient: "+15550006666" }
      ],
      message: "Estimate ready"
    },
    job: buildApprovedJob({
      customer: {
        name: "Alex Rivera",
        phone: "+15550006666",
        email: "customer@example.com",
        address: "10 Oak Street"
      },
      delivery: priorDelivery
    }),
    observability: {
      recordSendCall(metric) {
        sendMetrics.push(metric);
      },
      log() {}
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-10"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  assert.equal(harness.response?.body?.idempotency?.replayed, true);
  assert.equal(harness.response?.body?.delivery?.status, "pending_consent");
  assert.equal(harness.sendCalls.length, 0);
  assert.deepEqual(sendMetrics, [{ success: true, replayed: true }]);
});

test("job send succeeds when the Idempotency-Key header is omitted (fallback key derivation)", async () => {
  // Regression test for a ReferenceError: the fallback key derivation used
  // to call a function (`buildDeliveryTargetSignature`) that doesn't exist
  // anywhere in this module, so any caller that omitted the header (a
  // future integration, a manual API call, a retry that dropped the
  // header) hit an uncaught exception that surfaced as a 500.
  const harness = createRouteHarness({
    headers: { "idempotency-key": undefined },
    body: {
      channel: "email",
      recipient: "customer@example.com",
      message: "Approved estimate attached."
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-no-idempotency-header"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  assert.equal(typeof harness.response?.body?.idempotency?.key, "string");
  assert.ok(harness.response?.body?.idempotency?.key.length > 0);
  assert.equal(harness.response?.body?.idempotency?.replayed, false);
  assert.equal(harness.response?.body?.delivery?.status, "sent");
  assert.equal(harness.sendCalls.length, 1);
});

test("job send serializes concurrent requests for the same job so no attempt is lost to a last-write-wins race", async () => {
  const jobsById = new Map();
  jobsById.set("job-concurrent-1", buildApprovedJob({ id: "job-concurrent-1", delivery: null }));
  const observedSendKeys = [];

  const sanitizeString = (value, maxLength) => {
    if (typeof value === "string") {
      return value.trim().slice(0, maxLength);
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value).slice(0, maxLength);
    }
    return null;
  };

  const route = createJobSendRouteSupport({
    authenticate: () => ({ ok: true, principal: { orgId: "org-demo", userId: "user-dev" } }),
    resolveRequestOrg: () => ({ ok: true, orgId: "org-demo" }),
    readJsonBody: async (request) => request.__body,
    writeJson: (response, status, body) => {
      response.status = status;
      response.body = body;
    },
    getStore: () => ({
      async findByOrgAndId(orgId, jobId) {
        return {
          job: jobsById.get(jobId) || null,
          persistence: { persisted: true, degraded: false }
        };
      },
      async upsert(orgId, nextJob) {
        // A tiny delay simulates real disk/network I/O, so without the
        // per-job send lock, two concurrent requests would both read the job
        // before either writes it back.
        await new Promise((resolve) => setTimeout(resolve, 5));
        jobsById.set(nextJob.id, nextJob);
        return { ok: true, job: nextJob, persistence: { persisted: true, degraded: false } };
      },
      async listByOrg() {
        return { jobs: [] };
      }
    }),
    sanitizeString,
    sanitizePositiveInteger: (value) => {
      const number = Number(value);
      return Number.isInteger(number) && number > 0 ? number : null;
    },
    resolveRequestOrigin: () => "https://app.tradeflow.test",
    publicCustomerSignOff: {
      createCustomerSignOffIssue: () => ({
        tokenHash: "signoff-hash",
        issuedAt: "2026-07-14T20:00:00.000Z",
        expiresAt: "2026-07-14T21:00:00.000Z",
        signOffUrl: "https://customer.tradeflow.test/signoff?token=signoff-token"
      }),
      createCustomerSignOffRecord: () => ({ status: "pending" }),
      normalizeCustomerSignOff: () => null
    },
    publicSmsConsent: {
      normalizeSmsConsent: (value) => value || null,
      createSmsConsentIssue: () => ({}),
      createSmsConsentRecord: () => ({}),
      buildPublicSmsConsentView: (value) => value,
      buildSmsConsentRequestMessage: () => ""
    },
    smsConsentRegistry: {
      async listByOrg() {
        return { approvals: [] };
      }
    },
    deliveryPipeline: {
      async send(request) {
        observedSendKeys.push(request.idempotencyKey);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          ok: true,
          provider: "email",
          channel: request.channel,
          statusCode: 200,
          providerStatus: "sent",
          providerMessageId: `msg-${request.idempotencyKey}`
        };
      }
    },
    observability: { recordSendCall() {}, log() {} },
    sanitizeProviderMetricReason: (value) => value,
    normalizeDelivery: (value) => value,
    smsConsentPageBaseUrl: "https://tradeflow.test/sms-consent",
    persistenceStrictMode: false,
    tokenMap: new Map(),
    sessionStore: {
      resolveAccessToken: () => ({ ok: true, principal: { orgId: "org-demo" } })
    }
  });

  function buildConcurrentRequest(idempotencyKey) {
    return {
      method: "POST",
      headers: {
        authorization: "Bearer dev-local-token",
        "x-tradeflow-org": "org-demo",
        "idempotency-key": idempotencyKey
      },
      __body: { channel: "email", recipient: "customer@example.com", message: "Estimate ready" }
    };
  }

  const responseA = {};
  const responseB = {};

  await Promise.all([
    route.handleJobSendRequest(buildConcurrentRequest("key-a"), responseA, {
      jobId: "job-concurrent-1",
      requestContext: { requestId: "request-a" }
    }),
    route.handleJobSendRequest(buildConcurrentRequest("key-b"), responseB, {
      jobId: "job-concurrent-1",
      requestContext: { requestId: "request-b" }
    })
  ]);

  assert.equal(responseA.status, 200);
  assert.equal(responseB.status, 200);
  assert.equal(observedSendKeys.length, 2);

  const finalJob = jobsById.get("job-concurrent-1");
  const attemptKeys = (finalJob.delivery?.attempts || [])
    .map((attempt) => attempt.idempotencyKey)
    .sort();
  // Both concurrent sends' attempt records -- and the sign-off token hash
  // minted for each -- must survive; previously the second write silently
  // discarded the first attempt (last-write-wins with no lock across the
  // request).
  assert.deepEqual(attemptKeys, ["key-a", "key-b"]);
  assert.equal(finalJob.delivery.attempts.length, 2);
});

test("job send caps retained delivery attempts instead of growing the array without bound", async () => {
  const priorAttempts = Array.from({ length: 20 }, (_, index) => ({
    idempotencyKey: `prior-attempt-${index}`,
    attemptNumber: index + 1,
    status: "sent",
    targets: []
  }));
  const harness = createRouteHarness({
    // Use email (not sms) so consent gating never enters into it — this test is
    // only about attempt-array capping.
    body: {
      deliveries: [{ channel: "email", recipient: "customer@example.com" }],
      message: "Another update"
    },
    job: buildApprovedJob({
      delivery: {
        status: "sent",
        attemptCount: priorAttempts.length,
        firstAttemptAt: "2026-07-01T00:00:00.000Z",
        attempts: priorAttempts
      }
    }),
    headers: {
      "idempotency-key": "the-21st-attempt"
    }
  });

  await harness.route.handleJobSendRequest(
    harness.request,
    {},
    {
      jobId: harness.job.id,
      requestContext: {
        requestId: "request-11"
      }
    }
  );

  assert.equal(harness.response?.status, 200);
  const delivery = harness.response?.body?.delivery;
  // 20 prior attempts plus this new one is 21 — the oldest one drops off so
  // storage doesn't grow without bound, but the running count/number stay
  // monotonic so the audit trail's numbering doesn't appear to reset.
  assert.equal(delivery?.attempts?.length, 20);
  assert.equal(delivery?.attempts?.[0]?.idempotencyKey, "prior-attempt-1");
  assert.equal(delivery?.attempts?.at(-1)?.idempotencyKey, "the-21st-attempt");
  assert.equal(delivery?.attemptCount, 21);
});
