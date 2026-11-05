import test from "node:test";
import assert from "node:assert/strict";
import { createTradeflowClient } from "../apps/mobile/src/api/tradeflow-client.js";
import { createJsonResponse } from "./helpers/http-test-helpers.js";
import { makeMobileJob as makeJob } from "./helpers/job-fixtures.js";

test("mobile client approveAndSend approves then calls send endpoint", async () => {
  const requests = [];
  const job = makeJob("job-mobile-approve-send");
  const approvedJob = {
    ...job,
    status: "approved",
    customerMessage: "Customer-ready estimate."
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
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
    assert.equal(requests[0].url, `https://backend.test/api/jobs/${encodeURIComponent(job.id)}`);
    assert.equal(requests[0].init.method, "PUT");
    assert.equal(requests[0].init.headers.Authorization, "Bearer token-mobile");
    assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-mobile");
    assert.equal(typeof requests[0].init.headers["x-tradeflow-client-request-id"], "string");
    assert.equal(requests[0].init.headers["x-tradeflow-client-request-id"].length > 0, true);

    assert.equal(requests[1].url, `https://backend.test/api/jobs/${encodeURIComponent(job.id)}/send`);
    assert.equal(requests[1].init.method, "POST");
    assert.equal(typeof requests[1].init.headers["Idempotency-Key"], "string");
    assert.ok(requests[1].init.headers["Idempotency-Key"].startsWith("mobile-send-job-mobile-approve-send-"));
    assert.equal(typeof requests[1].init.headers["x-tradeflow-client-request-id"], "string");
    assert.equal(requests[1].init.headers["x-tradeflow-client-request-id"].length > 0, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client cleans formatted phone numbers before send", async () => {
  const requests = [];
  const job = makeJob("job-mobile-phone-clean", {
    customer: {
      name: "Nicholas",
      phone: "(602) 210-0424",
      email: "",
      address: "10 Oak Street"
    }
  });
  const approvedJob = {
    ...job,
    status: "approved",
    customerMessage: "Estimate ready."
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`)) {
      return createJsonResponse(200, { job: approvedJob });
    }

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`)) {
      return createJsonResponse(200, {
        job: approvedJob,
        delivery: {
          channel: "sms",
          recipient: "+16022100424",
          status: "sent",
          attemptCount: 1,
          attempts: []
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await client.approveAndSend(job, "Estimate ready.");
    const sendRequest = requests.find((entry) =>
      entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`)
    );
    const sendBody = JSON.parse(sendRequest.init.body || "{}");
    assert.equal(sendBody.recipient, "+16022100424");
    assert.deepEqual(sendBody.deliveries, [{ channel: "sms", recipient: "+16022100424" }]);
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
    baseUrl: "https://backend.test",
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

test("mobile client preserves approved job context when send fails with network error", async () => {
  const job = makeJob("job-mobile-send-network-failure");
  const approvedJob = {
    ...job,
    status: "approved",
    customerMessage: "Approved but network send fails."
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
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
      const networkError = new TypeError("Network request failed");
      // Model a non-HTTP transport error while keeping approved context available for UI recovery.
      networkError.approvedJob = approvedJob;
      throw networkError;
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await assert.rejects(
      async () => client.approveAndSend(job, approvedJob.customerMessage),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 502);
        assert.match(error.message, /network request failed/i);
        assert.equal(error.approvedJob?.id, approvedJob.id);
        assert.equal(error.approvedJob?.status, "approved");
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test("mobile client approveAndSend uses email delivery when phone is blank", async () => {
  const requests = [];
  const job = makeJob("job-mobile-email-send", {
    customer: {
      name: "Email Customer",
      phone: "",
      address: "42 Service Lane",
      email: "customer@example.com"
    },
    customerMessage: "Email estimate."
  });
  const approvedJob = {
    ...job,
    status: "approved"
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`)) {
      return createJsonResponse(200, { job: approvedJob });
    }

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`)) {
      return createJsonResponse(200, {
        job: approvedJob,
        delivery: {
          channel: "email",
          recipient: "customer@example.com",
          message: approvedJob.customerMessage,
          status: "sent",
          attemptCount: 1,
          attempts: []
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const response = await client.approveAndSend(job, approvedJob.customerMessage);
    assert.equal(response.delivery?.channel, "email");
    assert.equal(response.delivery?.recipient, "customer@example.com");

    const sendRequest = requests.find((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`));
    const sendBody = JSON.parse(sendRequest.init.body || "{}");
    assert.equal(sendBody.channel, "email");
    assert.equal(sendBody.recipient, "customer@example.com");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client approveAndSend sends both sms and email deliveries when both contacts exist", async () => {
  const requests = [];
  const job = makeJob("job-mobile-dual-send", {
    customer: {
      name: "Dual Contact Customer",
      phone: "+15550008888",
      email: "customer@example.com",
      address: "42 Service Lane"
    },
    customerMessage: "Dual-channel estimate."
  });
  const approvedJob = {
    ...job,
    status: "approved"
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`)) {
      return createJsonResponse(200, { job: approvedJob });
    }

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`)) {
      return createJsonResponse(200, {
        job: approvedJob,
        delivery: {
          channel: "multi",
          recipient: "+15550008888, customer@example.com",
          message: approvedJob.customerMessage,
          status: "sent",
          attemptCount: 1,
          targetCount: 2,
          targets: [
            {
              channel: "sms",
              recipient: "+15550008888",
              status: "sent",
              provider: "twilio"
            },
            {
              channel: "email",
              recipient: "customer@example.com",
              status: "sent",
              provider: "resend"
            }
          ],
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
    const response = await client.approveAndSend(job, approvedJob.customerMessage);
    assert.equal(response.delivery?.channel, "multi");
    assert.equal(response.delivery?.targetCount, 2);
    assert.equal(Array.isArray(response.delivery?.targets), true);
    assert.equal(response.delivery?.targets?.length, 2);

    const sendRequest = requests.find((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`));
    const sendBody = JSON.parse(sendRequest.init.body || "{}");
    assert.equal(sendBody.channel, "sms");
    assert.equal(sendBody.recipient, "+15550008888");
    assert.equal(Array.isArray(sendBody.deliveries), true);
    assert.equal(sendBody.deliveries.length, 2);
    assert.deepEqual(sendBody.deliveries.map((target) => target.channel), ["sms", "email"]);
    assert.deepEqual(sendBody.deliveries.map((target) => target.recipient), [
      "+15550008888",
      "customer@example.com"
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client exposes approved job when delivery target validation fails", async () => {
  const requests = [];
  const job = makeJob("job-mobile-send-missing-contact", {
    customer: {
      name: "No Contact Customer",
      phone: "",
      address: ""
    },
    customerMessage: "Approved but contact is missing."
  });
  const approvedJob = {
    ...job,
    status: "approved"
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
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

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await assert.rejects(
      async () => client.approveAndSend(job, approvedJob.customerMessage),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 422);
        assert.match(error.message, /no customer phone\/email/i);
        assert.equal(error.approvedJob?.id, approvedJob.id);
        assert.equal(error.approvedJob?.status, "approved");
        return true;
      }
    );

    assert.equal(requests.length, 1);
    assert.equal(requests[0].init.method, "PUT");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob runs staged status pipeline and provider calls", async () => {
  const requests = [];
  const job = makeJob("job-mobile-capture", {
    status: "draft",
    summary: "",
    recommendedFollowUp: "",
    customerMessage: "",
    lineItems: [],
    rawTranscript: "",
    photos: []
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "transcribed text",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Customer needs leak repair",
          lineItems: [{ description: "Labor", quantity: 2, unitPrice: 95, total: 190 }],
          recommendedFollowUp: "Recheck pressure in 30 days",
          customerMessage: "Estimate is ready."
        },
        meta: { source: "provider", usedFallback: false }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      audioBase64: "UklGRiQAAABXQVZFZm10IBAAAAABAAEA",
      mimeType: "audio/wav",
      photos: [{ name: "leak.jpg", url: "file:///tmp/leak.jpg" }]
    });

    assert.equal(result.job.status, "ready_for_review");
    assert.equal(result.job.rawTranscript, "transcribed text");
    assert.equal(result.job.summary, "Customer needs leak repair");
    assert.equal(result.job.lineItems.length, 1);
    assert.equal(result.job.photos.length, 1);
    assert.equal(result.captureReview?.level, "low");
    assert.deepEqual(
      result.captureReview?.changes.map((item) => item.label),
      ["Scope summary", "Follow-up notes", "Customer message", "Estimate items"]
    );

    assert.equal(requests.length, 7);
    const jobSaves = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"));
    const transcribeCall = requests.find((entry) => entry.url.endsWith("/api/providers/transcribe"));
    const extractCall = requests.find((entry) => entry.url.endsWith("/api/providers/extract"));

    assert.equal(jobSaves.length, 5);
    assert.equal(jobSaves[0].status, "draft");
    assert.equal(jobSaves[1].status, "recording_added");
    assert.equal(jobSaves[2].status, "transcribing");
    assert.equal(jobSaves[3].status, "extracting");
    assert.equal(jobSaves[4].status, "ready_for_review");

    const finalSave = jobSaves[jobSaves.length - 1];
    assert.equal(finalSave.customer.name, "Alex Customer");
    assert.equal(finalSave.customer.phone, "+15550007777");
    assert.equal(finalSave.customer.address, "42 Service Lane");
    assert.equal(finalSave.rawTranscript, "transcribed text");
    assert.equal(finalSave.summary, "Customer needs leak repair");
    assert.equal(finalSave.recommendedFollowUp, "Recheck pressure in 30 days");
    assert.equal(finalSave.customerMessage, "Estimate is ready.");

    assert.ok(transcribeCall, "Expected transcribe provider call");
    assert.equal(transcribeCall.init.method, "POST");
    const transcribeBody = JSON.parse(transcribeCall.init.body || "{}");
    assert.equal(transcribeBody.audioBase64, "UklGRiQAAABXQVZFZm10IBAAAAABAAEA");
    assert.equal(transcribeBody.mimeType, "audio/wav");
    assert.equal(transcribeBody.transcript, "");

    assert.ok(extractCall, "Expected extract provider call");
    assert.equal(extractCall.init.method, "POST");
    const extractBody = JSON.parse(extractCall.init.body || "{}");
    assert.equal(extractBody.transcript, "transcribed text");
    assert.equal(extractBody.job?.id, job.id);
    assert.equal(extractBody.job?.status, "extracting");
    assert.equal(extractBody.job?.tradeType, "plumbing");
    assert.equal(extractBody.job?.laborRate, 125);
    assert.equal(Array.isArray(extractBody.job?.lineItems), true);
    assert.equal(extractBody.job?.lineItems?.length, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(extractBody.job, "rawTranscript"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(extractBody.job, "photos"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob uses configured default labor rate when the job is missing one", async () => {
  const requests = [];
  const job = makeJob("job-mobile-capture-default-rate", {
    status: "draft",
    laborRate: null,
    summary: "",
    recommendedFollowUp: "",
    customerMessage: "",
    lineItems: [],
    rawTranscript: "",
    photos: []
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile",
    defaultLaborRate: 142.5
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "transcribed text",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Customer needs leak repair",
          lineItems: [{ description: "Labor", quantity: 2, unitPrice: 95, total: 190 }],
          recommendedFollowUp: "Recheck pressure in 30 days",
          customerMessage: "Estimate is ready."
        },
        meta: { source: "provider", usedFallback: false }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "fallback-rate voice note"
    });

    assert.equal(result.job.laborRate, 142.5);

    const extractCall = requests.find((entry) => entry.url.endsWith("/api/providers/extract"));
    const extractBody = JSON.parse(extractCall.init.body || "{}");
    assert.equal(extractBody.job?.laborRate, 142.5);

    const jobSaves = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"));
    assert.equal(jobSaves[0].laborRate, 142.5);
    assert.equal(jobSaves[jobSaves.length - 1].laborRate, 142.5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob applies non-empty voice contact updates", async () => {
  const requests = [];
  const job = makeJob("job-mobile-capture-contact", {
    status: "draft",
    customer: {
      name: "New Customer",
      phone: "",
      address: ""
    },
    summary: "",
    recommendedFollowUp: "",
    customerMessage: "",
    lineItems: [],
    rawTranscript: ""
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "Customer is Jordan Lee. Phone is 555-222-3333. Email is jordan@example.com. Address is 19 Pine Road.",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Customer needs faucet repair",
          lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }],
          recommendedFollowUp: "No follow-up needed.",
          customerMessage: "Estimate is ready.",
          customer: {
            name: "Jordan Lee",
            phone: "555-222-3333",
            address: "19 Pine Road",
            email: "jordan@example.com"
          }
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "spoken contact details"
    });

    assert.equal(result.job.customer.name, "Jordan Lee");
    assert.equal(result.job.customer.phone, "555-222-3333");
    assert.equal(result.job.customer.address, "19 Pine Road");
    assert.equal(result.job.customer.email, "jordan@example.com");

    const finalSave = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"))
      .at(-1);

    assert.equal(finalSave.customer.name, "Jordan Lee");
    assert.equal(finalSave.customer.phone, "555-222-3333");
    assert.equal(finalSave.customer.address, "19 Pine Road");
    assert.equal(finalSave.customer.email, "jordan@example.com");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob ignores blank voice contact updates", async () => {
  const requests = [];
  const job = makeJob("job-mobile-capture-blank-contact", {
    status: "draft",
    customer: {
      name: "Alex Customer",
      phone: "+15550007777",
      address: "42 Service Lane",
      email: "alex@example.com"
    },
    summary: "",
    recommendedFollowUp: "",
    customerMessage: "",
    lineItems: [],
    rawTranscript: ""
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      const responseJob = payload.status === "ready_for_review"
        ? payload
        : {
          ...payload,
          customer: {
            ...(payload.customer || {}),
            email: ""
          }
        };
      return createJsonResponse(200, { job: responseJob });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "Only replace the faucet cartridge.",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Replace faucet cartridge",
          lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }],
          recommendedFollowUp: "No follow-up needed.",
          customerMessage: "Estimate is ready.",
          customer: {
            name: "   ",
            phone: "",
            address: "   ",
            email: "   "
          }
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "no contact changes"
    });

    assert.equal(result.job.customer.name, "Alex Customer");
    assert.equal(result.job.customer.phone, "+15550007777");
    assert.equal(result.job.customer.address, "42 Service Lane");
    assert.equal(result.job.customer.email, "alex@example.com");

    const finalSave = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"))
      .at(-1);
    assert.equal(finalSave.customer.email, "alex@example.com");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob applies explicit voice edits while keeping extracted scope fields", async () => {
  const requests = [];
  const job = makeJob("job-mobile-capture-voice-edits", {
    status: "draft",
    customer: {
      name: "Existing Customer",
      phone: "+15550007777",
      address: "42 Service Lane",
      email: "existing@example.com"
    },
    laborRate: 95,
    summary: "Manual summary from the contractor",
    recommendedFollowUp: "Manual follow-up note",
    customerMessage: "Manual customer message",
    lineItems: [
      { description: "Manual labor", quantity: 1, unitPrice: 95, total: 95 }
    ],
    rawTranscript: ""
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "Change labor rate to 145. Customer name is Jordan Lee. Phone number is 555-222-3333. Email is jordan@example.com. Address is 19 Pine Road.",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Provider summary that should not overwrite manual text",
          lineItems: [
            { description: "Provider labor", quantity: 3, unitPrice: 145, total: 435 }
          ],
          recommendedFollowUp: "Provider follow-up that should not overwrite manual text",
          customerMessage: "Provider customer message that should not overwrite manual text",
          customer: {
            name: "Provider Customer",
            phone: "999-999-9999",
            address: "Provider address",
            email: "provider@example.com"
          }
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "voice edit instructions"
    });

    assert.equal(result.job.laborRate, 145);
    assert.equal(result.job.customer.name, "Jordan Lee");
    assert.equal(result.job.customer.phone, "555-222-3333");
    assert.equal(result.job.customer.address, "19 Pine Road");
    assert.equal(result.job.customer.email, "jordan@example.com");
    assert.equal(result.captureReview, null);
    assert.equal(result.job.summary, "Provider summary that should not overwrite manual text");
    assert.equal(result.job.recommendedFollowUp, "Provider follow-up that should not overwrite manual text");
    assert.equal(result.job.customerMessage, "Provider customer message that should not overwrite manual text");
    assert.equal(result.job.lineItems.length, 1);
    assert.equal(result.job.lineItems[0].description, "Provider labor");
    assert.equal(result.job.lineItems[0].quantity, 3);
    assert.equal(result.job.lineItems[0].unitPrice, 145);
    assert.equal(result.job.lineItems[0].total, 435);

    const finalSave = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"))
      .at(-1);

    assert.equal(finalSave.summary, "Provider summary that should not overwrite manual text");
    assert.equal(finalSave.recommendedFollowUp, "Provider follow-up that should not overwrite manual text");
    assert.equal(finalSave.customerMessage, "Provider customer message that should not overwrite manual text");
    assert.equal(finalSave.lineItems.length, 1);
    assert.equal(finalSave.laborRate, 145);

    const extractCall = requests.find((entry) => entry.url.endsWith("/api/providers/extract"));
    const extractBody = JSON.parse(extractCall.init.body || "{}");
    assert.equal(extractBody.job?.laborRate, 145);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob preserves explicit scope and line-item voice edits through extraction", async () => {
  const requests = [];
  const job = makeJob("job-mobile-capture-voice-expansion", {
    status: "draft",
    customer: {
      name: "Existing Customer",
      phone: "+15550007777",
      address: "42 Service Lane",
      email: "existing@example.com"
    },
    laborRate: 95,
    summary: "Manual summary from the contractor",
    recommendedFollowUp: "Manual follow-up note",
    customerMessage: "Manual customer message",
    lineItems: [
      { description: "Manual labor", quantity: 1, unitPrice: 95, total: 95 }
    ],
    rawTranscript: ""
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "Summary is Replace the leaking shutoff valve. Recommended follow up is Schedule a return visit. Customer message is Your estimate is ready. Add two hours of diagnostic labor.",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Provider summary that should not overwrite explicit scope",
          lineItems: [
            { description: "Provider labor", quantity: 3, unitPrice: 145, total: 435 }
          ],
          recommendedFollowUp: "Provider follow-up that should not overwrite explicit note",
          customerMessage: "Provider customer message that should not overwrite explicit note",
          customer: {
            name: "Provider Customer",
            phone: "999-999-9999",
            address: "Provider address",
            email: "provider@example.com"
          }
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "voice edit instructions"
    });

    assert.equal(result.job.summary, "Replace the leaking shutoff valve");
    assert.equal(result.job.recommendedFollowUp, "Schedule a return visit");
    assert.equal(result.job.customerMessage, "Your estimate is ready");
    assert.equal(result.job.lineItems.length, 3);
    assert.equal(result.job.lineItems[0].description, "Manual labor");
    assert.equal(result.job.lineItems[1].description, "diagnostic labor");
    assert.equal(result.job.lineItems[1].quantity, 2);
    assert.equal(result.job.lineItems[1].unitPrice, 95);
    assert.equal(result.job.lineItems[1].total, 190);
    assert.equal(result.job.lineItems[2].description, "Provider labor");

    const finalSave = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"))
      .at(-1);

    assert.equal(finalSave.summary, "Replace the leaking shutoff valve");
    assert.equal(finalSave.recommendedFollowUp, "Schedule a return visit");
    assert.equal(finalSave.customerMessage, "Your estimate is ready");
    assert.equal(finalSave.lineItems.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob supports ready-for-review recapture without status regression", async () => {
  const requests = [];
  const job = makeJob("job-mobile-recapture", {
    status: "ready_for_review",
    summary: "Original summary",
    recommendedFollowUp: "Original follow-up",
    customerMessage: "Original message",
    rawTranscript: "Original transcript",
    scheduledFor: "2026-06-30",
    assignedTo: "Mike",
    laborRate: 95,
    lineItems: [
      { description: "Existing labor", quantity: 2, unitPrice: 95, total: 190 }
    ],
    photos: [{ name: "before.jpg", url: "file:///tmp/before.jpg" }]
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "Add one hour of additional labor for diagnosis.",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Updated repair scope that must not wipe the prior estimate",
          lineItems: [{ description: "Replacement-only labor", quantity: 9, unitPrice: 1, total: 9 }],
          recommendedFollowUp: "Confirm added work.",
          customerMessage: "Updated estimate is ready."
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "new voice note",
      photos: [{ name: "after.jpg", url: "file:///tmp/after.jpg" }]
    });

    assert.equal(result.job.status, "ready_for_review");
    assert.equal(result.job.rawTranscript, "Add one hour of additional labor for diagnosis.");
    // Recapture must preserve prior estimate text/schedule. Explicit voice
    // line-item adds are kept; extraction must not replace the estimate.
    assert.equal(result.job.summary, "Original summary");
    assert.equal(result.job.recommendedFollowUp, "Original follow-up");
    assert.equal(result.job.customerMessage, "Original message");
    assert.equal(result.job.scheduledFor, "2026-06-30");
    assert.equal(result.job.assignedTo, "Mike");
    assert.equal(result.job.lineItems.length, 2);
    assert.equal(result.job.lineItems[0].description, "Existing labor");
    assert.equal(result.job.lineItems[0].total, 190);
    assert.equal(result.job.lineItems[1].description, "additional labor for diagnosis");
    assert.equal(result.job.lineItems[1].quantity, 1);
    assert.equal(result.job.lineItems[1].unitPrice, 95);
    assert.equal(result.job.photos.length, 2);

    const jobSaves = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"));

    assert.equal(jobSaves.length, 3);
    assert.deepEqual(
      jobSaves.map((payload) => payload.status),
      ["ready_for_review", "ready_for_review", "ready_for_review"]
    );
    assert.equal(jobSaves[0].photos.length, 2);
    assert.equal(jobSaves[1].rawTranscript, "Add one hour of additional labor for diagnosis.");
    assert.equal(jobSaves[2].summary, "Original summary");
    assert.equal(jobSaves[2].scheduledFor, "2026-06-30");
    assert.equal(jobSaves[2].lineItems.length, 2);
    assert.equal(jobSaves[2].lineItems[0].description, "Existing labor");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob schedule voice note does not wipe estimate fields", async () => {
  const requests = [];
  const job = makeJob("job-mobile-schedule-voice", {
    status: "ready_for_review",
    summary: "Prior estimate summary",
    recommendedFollowUp: "Prior follow-up",
    customerMessage: "Prior customer message",
    rawTranscript: "Prior transcript",
    scheduledFor: "",
    assignedTo: "",
    laborRate: 95,
    lineItems: [
      { description: "Diagnostic labor", quantity: 1, unitPrice: 95, total: 95 },
      { description: "Parts", quantity: 2, unitPrice: 40, total: 80 }
    ]
  });

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const payload = JSON.parse(init.body || "{}");
      return createJsonResponse(200, { job: payload });
    }

    if (url.endsWith("/api/providers/transcribe")) {
      return createJsonResponse(200, {
        transcript: "Schedule for tomorrow. Assign to Mike.",
        meta: { source: "provider", usedFallback: false }
      });
    }

    if (url.endsWith("/api/providers/extract")) {
      return createJsonResponse(200, {
        extraction: {
          summary: "Extractor rewrite that must not replace the estimate",
          lineItems: [{ description: "Wrong replacement labor", quantity: 9, unitPrice: 1, total: 9 }],
          recommendedFollowUp: "Extractor follow-up",
          customerMessage: "Extractor message"
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.processCapturedJob(job, {
      transcript: "schedule voice note"
    });

    assert.match(result.job.scheduledFor, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(result.job.assignedTo, "Mike");
    assert.equal(result.job.summary, "Prior estimate summary");
    assert.equal(result.job.recommendedFollowUp, "Prior follow-up");
    assert.equal(result.job.customerMessage, "Prior customer message");
    assert.equal(result.job.laborRate, 95);
    assert.equal(result.job.lineItems.length, 2);
    assert.equal(result.job.lineItems[0].description, "Diagnostic labor");
    assert.equal(result.job.lineItems[0].total, 95);
    assert.equal(result.job.lineItems[1].description, "Parts");
    assert.equal(result.job.lineItems[1].total, 80);

    const finalSave = requests
      .filter((entry) => entry.url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`))
      .map((entry) => JSON.parse(entry.init.body || "{}"))
      .at(-1);
    assert.equal(finalSave.summary, "Prior estimate summary");
    assert.equal(finalSave.lineItems.length, 2);
    assert.match(finalSave.scheduledFor, /^\d{4}-\d{2}-\d{2}$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client processCapturedJob rejects approved status", async () => {
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  await assert.rejects(
    async () => client.processCapturedJob(makeJob("job-approved", { status: "approved" }), {
      transcript: "Existing transcript"
    }),
    (error) => {
      assert.equal(error.name, "ApiError");
      assert.equal(error.status, 409);
      assert.match(error.message, /only available before approval/i);
      return true;
    }
  );
});

test("mobile client transport guard allows localhost loopbacks and blocks non-local http", async () => {
  const allowedBaseUrls = [
    "http://localhost:4180",
    "http://127.0.0.1:4180",
    "http://[::1]:4180",
    "http://10.0.2.2:4180",
    "http://10.0.3.2:4180"
  ];

  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return createJsonResponse(200, { jobs: [] });
  };

  try {
    for (const baseUrl of allowedBaseUrls) {
      const client = createTradeflowClient({
        baseUrl,
        authToken: "token-mobile",
        orgId: "org-mobile"
      });
      const jobs = await client.listJobs();
      assert.deepEqual(jobs, []);
    }

    await assert.rejects(
      async () => {
        const blockedClient = createTradeflowClient({
          baseUrl: "http://192.168.1.50:4180",
          authToken: "token-mobile",
          orgId: "org-mobile"
        });
        await blockedClient.listJobs();
      },
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 400);
        assert.match(error.message, /insecure backend url blocked/i);
        return true;
      }
    );

    assert.equal(requests.length, allowedBaseUrls.length);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client transport guard rejects malformed or non-http base URLs", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return createJsonResponse(200, { jobs: [] });
  };

  try {
    await assert.rejects(
      async () => {
        const client = createTradeflowClient({
          baseUrl: "not-a-url",
          authToken: "token-mobile",
          orgId: "org-mobile"
        });
        await client.listJobs();
      },
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 400);
        assert.match(error.message, /invalid/i);
        return true;
      }
    );

    await assert.rejects(
      async () => {
        const client = createTradeflowClient({
          baseUrl: "ftp://backend.test",
          authToken: "token-mobile",
          orgId: "org-mobile"
        });
        await client.listJobs();
      },
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 400);
        assert.match(error.message, /must use http or https/i);
        return true;
      }
    );

    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client uploadMedia posts image payload and returns backend media reference", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/media")) {
      return createJsonResponse(200, {
        media: {
          id: "media-123",
          url: "https://backend.test/api/media/org-mobile/media-123.jpg",
          mimeType: "image/jpeg",
          fileName: "job-photo.jpg",
          bytes: 1234,
          createdAt: "2026-05-16T00:00:00.000Z"
        }
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const media = await client.uploadMedia({
      imageBase64: "aW1hZ2UtYnl0ZXM=",
      mimeType: "image/jpeg",
      fileName: "job-photo.jpg",
      width: 1200,
      height: 800
    });

    assert.equal(media.id, "media-123");
    assert.equal(media.url, "https://backend.test/api/media/org-mobile/media-123.jpg");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://backend.test/api/media");
    assert.equal(requests[0].init.method, "POST");
    assert.equal(requests[0].init.headers.Authorization, "Bearer token-mobile");
    assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-mobile");
    const body = JSON.parse(requests[0].init.body || "{}");
    assert.equal(body.imageBase64, "aW1hZ2UtYnl0ZXM=");
    assert.equal(body.mimeType, "image/jpeg");
    assert.equal(body.fileName, "job-photo.jpg");
    assert.equal(body.width, 1200);
    assert.equal(body.height, 800);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client validateConnection checks health and job listing with auth/org headers", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/health")) {
      return createJsonResponse(200, { status: "ok", ready: true });
    }
    if (url.endsWith("/api/jobs")) {
      return createJsonResponse(200, { jobs: [{ id: "job-a" }, { id: "job-b" }] });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.validateConnection();
    assert.equal(result.health?.ready, true);
    assert.equal(result.jobCount, 2);

    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, "https://backend.test/health");
    assert.equal(requests[1].url, "https://backend.test/api/jobs");
    assert.equal(requests[0].init.headers.Authorization, "Bearer token-mobile");
    assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-mobile");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client clearOrgData deletes the current org workspace data", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile",
    sessionAuth: {
      accessToken: "session-token-mobile",
      refreshToken: "refresh-token-mobile"
    }
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/orgs/data")) {
      return createJsonResponse(200, {
        ok: true,
        orgId: "org-mobile",
        mode: "purge",
        deletedCount: 4,
        mediaRemovedCount: 1,
        mediaPurged: true
      });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const result = await client.clearOrgData();
    assert.equal(result.mode, "purge");
    assert.equal(result.deletedCount, 4);
    assert.equal(result.mediaRemovedCount, 1);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://backend.test/api/orgs/data");
    assert.equal(requests[0].init.method, "DELETE");
    assert.equal(requests[0].init.headers.Authorization, "Bearer session-token-mobile");
    assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-mobile");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client prefers session access token over static auth token", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile",
    sessionAuth: {
      accessToken: "session-token-mobile",
      refreshToken: "refresh-token-mobile"
    }
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/jobs")) {
      return createJsonResponse(200, { jobs: [] });
    }
    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const jobs = await client.listJobs();
    assert.deepEqual(jobs, []);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].init.headers.Authorization, "Bearer session-token-mobile");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client uses static fallback only for the cross-org retry", async () => {
  const requests = [];
  const job = makeJob("job-mobile-cross-org-fallback");
  const approvedJob = {
    ...job,
    status: "approved",
    customerMessage: "Customer-ready estimate."
  };

  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile",
    sessionAuth: {
      accessToken: "session-token-mobile",
      refreshToken: "refresh-token-mobile"
    }
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}`) && init.method === "PUT") {
      const authorization = init.headers.Authorization;
      if (authorization === "Bearer session-token-mobile") {
        return createJsonResponse(403, { error: "Cross-org access denied" });
      }

      if (authorization === "Bearer token-mobile") {
        return createJsonResponse(200, { job: approvedJob });
      }
    }

    if (url.endsWith(`/api/jobs/${encodeURIComponent(job.id)}/send`) && init.method === "POST") {
      assert.equal(init.headers.Authorization, "Bearer session-token-mobile");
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
    const response = await client.approveAndSend(job, approvedJob.customerMessage);
    assert.equal(response.job?.status, "approved");
    assert.equal(response.delivery?.status, "sent");

    assert.equal(requests.length, 3);
    assert.equal(requests[0].init.headers.Authorization, "Bearer session-token-mobile");
    assert.equal(requests[1].init.headers.Authorization, "Bearer token-mobile");
    assert.equal(requests[2].init.headers.Authorization, "Bearer session-token-mobile");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client signInWithAccessCode stores session and uses it on subsequent requests", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/auth/session/sign-in")) {
      return createJsonResponse(200, {
        sessionAuth: {
          accessToken: "session-token-signed-in",
          refreshToken: "refresh-token-signed-in",
          expiresAt: "2099-01-01T00:00:00.000Z"
        }
      });
    }
    if (url.endsWith("/api/jobs")) {
      return createJsonResponse(200, { jobs: [] });
    }
    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const signInResult = await client.signInWithAccessCode({
      accessCode: "access-code-123"
    });
    assert.equal(signInResult.sessionAuth?.accessToken, "session-token-signed-in");
    assert.equal(client.getSessionAuth()?.accessToken, "session-token-signed-in");

    await client.listJobs();

    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, "https://backend.test/api/auth/session/sign-in");
    assert.equal(requests[0].init.method, "POST");
    assert.equal(Object.prototype.hasOwnProperty.call(requests[0].init.headers, "Authorization"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(requests[0].init.headers, "x-tradeflow-org"), false);
    const signInBody = JSON.parse(requests[0].init.body || "{}");
    assert.equal(signInBody.accessCode, "access-code-123");
    assert.equal(Object.prototype.hasOwnProperty.call(signInBody, "orgId"), false);

    assert.equal(requests[1].url, "https://backend.test/api/jobs");
    assert.equal(requests[1].init.headers.Authorization, "Bearer session-token-signed-in");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client signInWithAccessCode accepts invite links with accessCode query params", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/auth/session/sign-in")) {
      return createJsonResponse(200, {
        session: {
          accessToken: "session-token-signed-in",
          refreshToken: "refresh-token-signed-in",
          expiresAt: "2099-01-01T00:00:00.000Z"
        }
      });
    }
    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const signInResult = await client.signInWithAccessCode({
      accessCode: "https://join.tradeflow.test/?accessCode=invite-code-789&ref=app"
    });
    assert.equal(signInResult.sessionAuth?.accessToken, "session-token-signed-in");

    assert.equal(requests.length, 1);
    const signInBody = JSON.parse(requests[0].init.body || "{}");
    assert.equal(signInBody.accessCode, "invite-code-789");
    assert.equal(Object.prototype.hasOwnProperty.call(signInBody, "orgId"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client signInWithAccessCode requires explicit access code", async () => {
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "",
    orgId: "org-mobile"
  });

  await assert.rejects(
    async () => client.signInWithAccessCode({ accessCode: "" }),
    (error) => {
      assert.equal(error.name, "ApiError");
      assert.equal(error.status, 422);
      assert.match(error.message, /access code/i);
      return true;
    }
  );
});

test("mobile client signInWithAccessCode rejects invalid session payloads", async () => {
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.endsWith("/api/auth/session/sign-in")) {
      return createJsonResponse(200, {
        sessionAuth: {
          refreshToken: "refresh-only"
        }
      });
    }
    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await assert.rejects(
      async () => client.signInWithAccessCode({ accessCode: "access-code-123" }),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 502);
        assert.match(error.message, /did not include access token/i);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client preserves backend error payload details", async () => {
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    createJsonResponse(503, {
      error: "Provider request failed",
      detail: "deepgram_http_400"
    });

  try {
    await assert.rejects(
      async () => client.listJobs(),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 503);
        assert.equal(error.responseDetail, "deepgram_http_400");
        assert.equal(error.responsePayload?.detail, "deepgram_http_400");
        assert.equal(error.responsePayload?.error, "Provider request failed");
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client refreshes session token once on 401 and retries request", async () => {
  const requests = [];
  const sessionUpdates = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile",
    sessionAuth: {
      accessToken: "session-token-old",
      refreshToken: "refresh-token-old"
    },
    onSessionAuthChanged(nextSessionAuth) {
      sessionUpdates.push(nextSessionAuth);
    }
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith("/api/jobs") && init.headers?.Authorization === "Bearer session-token-old") {
      return createJsonResponse(401, { error: "Session token expired" });
    }

    if (url.endsWith("/api/auth/session/refresh")) {
      return createJsonResponse(200, {
        session: {
          accessToken: "session-token-new",
          refreshToken: "refresh-token-new",
          expiresAt: "2099-01-01T00:00:00.000Z"
        }
      });
    }

    if (url.endsWith("/api/jobs") && init.headers?.Authorization === "Bearer session-token-new") {
      return createJsonResponse(200, { jobs: [{ id: "job-refreshed" }] });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    const jobs = await client.listJobs();
    assert.deepEqual(jobs, [{ id: "job-refreshed" }]);
    assert.equal(requests.length, 3);
    assert.equal(requests[0].url, "https://backend.test/api/jobs");
    assert.equal(requests[1].url, "https://backend.test/api/auth/session/refresh");
    assert.equal(requests[2].url, "https://backend.test/api/jobs");
    assert.equal(requests[2].init.headers.Authorization, "Bearer session-token-new");
    assert.equal(client.getSessionAuth()?.accessToken, "session-token-new");
    assert.equal(sessionUpdates.length, 1);
    assert.equal(sessionUpdates[0]?.accessToken, "session-token-new");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client clears session and surfaces re-sign-in error when refresh fails", async () => {
  const requests = [];
  const sessionUpdates = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile",
    sessionAuth: {
      accessToken: "session-token-old",
      refreshToken: "refresh-token-old"
    },
    onSessionAuthChanged(nextSessionAuth) {
      sessionUpdates.push(nextSessionAuth);
    }
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });

    if (url.endsWith("/api/jobs") && init.headers?.Authorization === "Bearer session-token-old") {
      return createJsonResponse(401, { error: "Invalid session token" });
    }

    if (url.endsWith("/api/auth/session/refresh")) {
      return createJsonResponse(401, { error: "Refresh token expired" });
    }

    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await assert.rejects(
      async () => client.listJobs(),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 401);
        assert.match(error.message, /sign in again/i);
        return true;
      }
    );

    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, "https://backend.test/api/jobs");
    assert.equal(requests[1].url, "https://backend.test/api/auth/session/refresh");
    assert.equal(client.getSessionAuth(), null);
    assert.equal(sessionUpdates.length, 1);
    assert.equal(sessionUpdates[0], null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client does not attempt refresh when static token auth fails", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/jobs")) {
      return createJsonResponse(401, { error: "Invalid bearer token" });
    }
    if (url.endsWith("/api/auth/session/refresh")) {
      return createJsonResponse(200, {
        session: {
          accessToken: "unexpected",
          refreshToken: "unexpected"
        }
      });
    }
    return createJsonResponse(404, { error: "Not found" });
  };

  try {
    await assert.rejects(
      async () => client.listJobs(),
      (error) => {
        assert.equal(error.name, "ApiError");
        assert.equal(error.status, 401);
        assert.match(error.message, /invalid bearer token/i);
        return true;
      }
    );

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://backend.test/api/jobs");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile client fails closed when no session/static token is available", async () => {
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "",
    orgId: "org-mobile",
    sessionAuth: null
  });

  await assert.rejects(
    async () => client.listJobs(),
    (error) => {
      assert.equal(error.name, "ApiError");
      assert.equal(error.status, 401);
      assert.match(error.message, /sign in again/i);
      return true;
    }
  );
});

test("mobile client fails closed after session auth is cleared even when static token exists", async () => {
  const sessionUpdates = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "access-code-123",
    orgId: "org-mobile",
    sessionAuth: {
      accessToken: "session-token-1",
      refreshToken: "refresh-token-1"
    },
    onSessionAuthChanged: (nextSessionAuth) => {
      sessionUpdates.push(nextSessionAuth);
    }
  });

  assert.ok(client.getSessionAuth());
  client.clearSessionAuth();
  assert.equal(client.getSessionAuth(), null);

  await assert.rejects(
    async () => client.listJobs(),
    (error) => {
      assert.equal(error.name, "ApiError");
      assert.equal(error.status, 401);
      assert.match(error.message, /sign in again/i);
      return true;
    }
  );

  assert.deepEqual(sessionUpdates, [null]);
});


test("mobile client createDepositCheckout posts deposit amount", async () => {
  const requests = [];
  const client = createTradeflowClient({
    baseUrl: "https://backend.test",
    authToken: "token-mobile",
    orgId: "org-mobile"
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, init });
    return createJsonResponse(200, {
      job: {
        id: "job-deposit-mobile",
        status: "approved",
        depositRequested: true,
        depositAmount: 45,
        depositCurrency: "USD",
        depositStatus: "pending",
        depositProvider: "simulated",
        depositSessionId: "sim_dep_1",
        depositCheckoutUrl: "https://backend.test/simulated-deposit-checkout?session=1"
      },
      deposit: {
        amount: 45,
        currency: "USD",
        status: "pending",
        provider: "simulated",
        sessionId: "sim_dep_1",
        checkoutUrl: "https://backend.test/simulated-deposit-checkout?session=1"
      }
    });
  };

  try {
    const response = await client.createDepositCheckout("job-deposit-mobile", {
      amount: 45,
      currency: "USD"
    });
    assert.equal(response.deposit?.status, "pending");
    assert.equal(response.deposit?.amount, 45);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://backend.test/api/jobs/job-deposit-mobile/deposit");
    assert.equal(requests[0].init.method, "POST");
    assert.equal(JSON.parse(requests[0].init.body).amount, 45);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
