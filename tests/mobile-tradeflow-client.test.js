import test from "node:test";
import assert from "node:assert/strict";
import { createTradeflowClient } from "../apps/mobile/src/api/tradeflow-client.js";

function createJsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

function makeJob(id = "job-mobile-1") {
  return {
    id,
    customer: {
      name: "Alex Customer",
      phone: "+15550007777"
    },
    tradeType: "plumbing",
    laborRate: 125,
    status: "ready_for_review",
    summary: "Summary",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "Default message",
    createdAt: new Date().toISOString()
  };
}

test("mobile client approveAndSend approves then calls send endpoint", async () => {
  const requests = [];
  const job = makeJob("job-mobile-approve-send");
  const approvedJob = {
    ...job,
    status: "approved",
    customerMessage: "Customer-ready estimate."
  };

  const client = createTradeflowClient({
    baseUrl: "http://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`)) {
      return createJsonResponse(200, {
        job: approvedJob
      });
    }

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`)) {
      return createJsonResponse(200, {
        job: approvedJob,
        delivery: {
          channel: "sms",
          recipient: approvedJob.customer.phone,
          message: approvedJob.customerMessage,
          status: "sent",
          attemptCount: 1,
          attempts: []
        },
        idempotency: {
          key: "server-key",
          replayed: false
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const response = await client.approveAndSend(job, "Customer-ready estimate.");
    assert.equal(response.job?.status, "approved");
    assert.equal(response.delivery?.channel, "sms");
    assert.equal(response.delivery?.recipient, "+15550007777");

    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, `http://backend.test/api/jobs/${encodeURIComponent(job.id)}`);
    assert.equal(requests[0].init.method, "PUT");
    assert.equal(requests[0].init.headers.Authorization, "Bearer token-mobile");
    assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-mobile");

    assert.equal(requests[1].url, `http://backend.test/api/jobs/${encodeURIComponent(job.id)}/send`);
    assert.equal(requests[1].init.method, "POST");
    assert.equal(typeof requests[1].init.headers["Idempotency-Key"], "string");
    assert.ok(requests[1].init.headers["Idempotency-Key"].startsWith("mobile-send-job-mobile-approve-send-"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client exposes approvedJob when send endpoint fails", async () => {
  const job = makeJob("job-mobile-send-failure");
  const approvedJob = {
    ...job,
    status: "approved",
    customerMessage: "Approved but send fails."
  };

  const client = createTradeflowClient({
    baseUrl: "http://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`)) {
      return createJsonResponse(200, {
        job: approvedJob
      });
    }

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`)) {
      return createJsonResponse(503, {
        error: "Simulated send failure"
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await assert.rejects(
      async () => client.approveAndSend(job, approvedJob.customerMessage),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 503);
        assert.equal(error.approvedJob?.id, approvedJob.id);
        assert.equal(error.approvedJob?.status, "approved");
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
