import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";

import { authHeaders, startBackend } from "./helpers/backend-test-harness.js";
import { makeBackendJob as makeJob } from "./helpers/job-fixtures.js";

async function startTwilioCaptureServer({
  statusCode = 200,
  responseBody = { sid: "SM_CAPTURED_BY_TEST", status: "queued" }
} = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      requests.push({
        method: request.method,
        url: request.url,
        body: Buffer.concat(chunks).toString("utf8")
      });
      response.writeHead(statusCode, { "Content-Type": "application/json" });
      response.end(JSON.stringify(responseBody));
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}/2010-04-01/Accounts/AC1234567890/Messages.json`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test("public sms consent post without a token records consent", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/sms-consents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approved: true,
        approvedByName: "Alex Rivera",
        mobile: "+15550006666",
        consent: true
      })
    });

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.smsConsent?.status, "approved");
    assert.equal(body.smsConsent?.requestedPhone, "+15550006666");
  } finally {
    await backend.stop();
  }
});

test("public sms opt-in persists an approved number and lets the estimate send skip first-time consent", async () => {
  const twilio = await startTwilioCaptureServer();
  const job = makeJob("job-public-sms-optin", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Public opt-in estimate ready",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000",
      TRADEFLOW_PUBLIC_SMS_CONSENT_ORG_ID: "org-demo",
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: twilio.url,
      TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL: "https://tradeflow.test/sms-consent",
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const issueResponse = await fetch(`${backend.baseUrl}/api/sms-consents/public`, {
      method: "GET"
    });

    assert.equal(issueResponse.status, 200);
    const issueBody = await issueResponse.json();
    assert.equal(typeof issueBody.token, "string");
    assert.equal(issueBody.smsConsent?.status, "requested");

    const approvalResponse = await fetch(`${backend.baseUrl}/api/sms-consents?token=${encodeURIComponent(issueBody.token)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approvedByName: "Alex Rivera",
        mobile: "+15550006666",
        reference: "Public opt-in estimate ready",
        consent: true
      })
    });

    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    assert.equal(approvalBody.smsConsent?.status, "approved");
    assert.equal(approvalBody.smsConsent?.requestedPhone, "+15550006666");

    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "public-sms-optin-send-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: "Estimate ready."
      })
    });

    assert.equal(sendResponse.status, 200);
    const sendBody = await sendResponse.json();
    assert.equal(sendBody.delivery?.status, "sent");
    assert.equal(twilio.requests.length, 1);
    const deliveredText = new URLSearchParams(twilio.requests[0].body).get("Body") || "";
    assert.equal(deliveredText.includes("consent needed"), false);
    assert.match(deliveredText, /Estimate ready\./);
  } finally {
    await backend.stop();
    await twilio.close();
  }
});
