import assert from "node:assert/strict";
import test from "node:test";

import { createJobSendRouteSupport } from "../apps/backend/src/routes/job-send.js";

test("job send continues to email when an sms target throws during send", async () => {
  const job = {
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
    recommendedFollowUp: "Check pressure next visit"
  };

  const sendCalls = [];
  let capturedResponse = null;

  const route = createJobSendRouteSupport({
    authenticate: () => ({
      ok: true,
      principal: { orgId: "org-demo", userId: "user-dev" }
    }),
    resolveRequestOrg: () => ({
      ok: true,
      orgId: "org-demo"
    }),
    readJsonBody: async () => ({
      deliveries: [
        { channel: "sms", recipient: "+15550001111" },
        { channel: "email", recipient: "customer@example.com" }
      ],
      message: "Approved estimate attached."
    }),
    writeJson: (_response, status, body) => {
      capturedResponse = { status, body };
    },
    getStore: () => ({
      async findByOrgAndId() {
        return {
          job,
          persistence: {
            persisted: true,
            degraded: false
          }
        };
      },
      async upsert(_orgId, nextJob) {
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
          jobs: []
        };
      }
    }),
    sanitizeString: (value, maxLength) => {
      if (typeof value === "string") {
        return value.trim().slice(0, maxLength);
      }
      if (typeof value === "number" && Number.isFinite(value)) {
        return String(value).slice(0, maxLength);
      }
      return null;
    },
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
      createCustomerSignOffRecord: () => ({
        status: "pending",
        tokenHash: "signoff-hash",
        issuedAt: "2026-07-14T20:00:00.000Z",
        expiresAt: "2026-07-14T21:00:00.000Z",
        signOffUrl: "https://customer.tradeflow.test/signoff?token=signoff-token"
      }),
      normalizeCustomerSignOff: () => null
    },
    publicSmsConsent: {
      normalizeSmsConsent: () => null,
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
    },
    deliveryPipeline: {
      async send(request) {
        sendCalls.push(request);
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
    },
    observability: {
      recordSendCall() {},
      log() {}
    },
    sanitizeProviderMetricReason: (value) => value,
    normalizeDelivery: (value) => value,
    smsConsentPageBaseUrl: "https://tradeflow.test/sms-consent",
    persistenceStrictMode: false,
    tokenMap: new Map(),
    sessionStore: {
      resolveAccessToken: () => ({
        ok: true,
        principal: { orgId: "org-demo", userId: "user-dev" }
      })
    }
  });

  await route.handleJobSendRequest(
    {
      method: "POST",
      headers: {
        authorization: "Bearer dev-local-token",
        "x-tradeflow-org": "org-demo",
        "idempotency-key": "route-email-fallback"
      }
    },
    {},
    {
      jobId: job.id,
      requestContext: {
        requestId: "request-1"
      }
    }
  );

  assert.equal(sendCalls.length, 2);
  assert.deepEqual(sendCalls.map((call) => call.channel), ["sms", "email"]);
  assert.equal(capturedResponse?.status, 200);
  assert.equal(capturedResponse?.body?.delivery?.status, "partial");
  assert.equal(capturedResponse?.body?.delivery?.targets?.[0]?.status, "failed");
  assert.equal(capturedResponse?.body?.delivery?.targets?.[1]?.status, "sent");
  assert.equal(capturedResponse?.body?.job?.customerSignOff?.status, "pending");
  assert.equal(capturedResponse?.body?.smsConsent?.status, "requested");
});
