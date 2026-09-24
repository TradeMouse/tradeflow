import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";

import { authHeaders, startBackend } from "./helpers/backend-test-harness.js";
import { makeBackendJob as makeJob } from "./helpers/job-fixtures.js";
import {
  buildConsentFieldAadForTest,
  buildSensitiveFieldAadForTest,
  decryptSensitiveFieldForTest
} from "./helpers/encryption-test-helpers.js";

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

test("public sms consent post without a token is rejected (no forged, unauthenticated approvals)", async () => {
  // Regression test for a critical vulnerability: POST /api/sms-consents
  // without a `token` query param used to write a fully-"approved" consent
  // record for any org and phone number with zero auth, proof of phone
  // ownership, or rate limiting. A session token must now be minted first
  // via GET /api/sms-consents/public before any consent can be recorded.
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/sms-consents?orgId=org-victim`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approved: true,
        approvedByName: "Attacker",
        mobile: "+15558675309",
        consent: true
      })
    });

    assert.equal(response.status, 422);
    const body = await response.json();
    assert.match(body.error || "", /token is required/i);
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

test("a job-linked consent token cannot be used to redirect the estimate SMS to a different phone number", async () => {
  // Regression test for a critical vulnerability: the approval handler used
  // to read the delivery phone from the request body first
  // (`payload.mobile || payload.phone`), so anyone holding a consent token
  // texted to the intended recipient could redirect the estimate SMS (and a
  // forged consent record) to an arbitrary number of their choosing.
  const twilio = await startTwilioCaptureServer();
  const job = makeJob("job-consent-redirect-attempt", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Consent redirect attempt",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000",
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: twilio.url,
      TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL: "https://tradeflow.test/sms-consent",
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "consent-redirect-attempt-send-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: "Estimate ready."
      })
    });

    assert.equal(sendResponse.status, 200);
    assert.equal(twilio.requests.length, 1);
    const consentText = new URLSearchParams(twilio.requests[0].body).get("Body") || "";
    const consentUrlMatch = consentText.match(/https:\/\/tradeflow\.test\/sms-consent\?[^\s]+/);
    assert.ok(consentUrlMatch);
    const consentToken = new URL(consentUrlMatch[0]).searchParams.get("token");
    assert.ok(consentToken);

    const attackerPhone = "+15559998888";
    const approvalResponse = await fetch(
      `${backend.baseUrl}/api/sms-consents?token=${encodeURIComponent(consentToken)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          approvedByName: "Attacker",
          mobile: attackerPhone,
          consent: true
        })
      }
    );

    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    assert.equal(approvalBody.smsConsent?.status, "approved");
    // The recipient of record must stay the phone the consent link was
    // actually texted to, never the payload-supplied override.
    assert.equal(approvalBody.smsConsent?.requestedPhone, "+15550006666");

    assert.equal(twilio.requests.length, 2);
    const deliveredTo = new URLSearchParams(twilio.requests[1].body).get("To") || "";
    assert.equal(deliveredTo, "+15550006666");
    assert.notEqual(deliveredTo, attackerPhone);
  } finally {
    await backend.stop();
    await twilio.close();
  }
});

test("public sms opt-in encrypts requestedPhone and approver name at rest when an encryption key is configured", async () => {
  // End-to-end companion to the sms-consent-registry unit tests: confirms
  // the real server process wires TRADEFLOW_BACKEND_ENCRYPTION_KEY into the
  // SMS-consent registry (not just the job store), closing Backend H9
  // (registry PII stored in plaintext outside the job store's encryption
  // scheme).
  const twilio = await startTwilioCaptureServer();
  const job = makeJob("job-public-sms-optin-encrypted", {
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
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal",
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-consent-encryption-key"
    }
  });

  try {
    const issueResponse = await fetch(`${backend.baseUrl}/api/sms-consents/public`, { method: "GET" });
    assert.equal(issueResponse.status, 200);
    const issueBody = await issueResponse.json();

    const approvalResponse = await fetch(`${backend.baseUrl}/api/sms-consents?token=${encodeURIComponent(issueBody.token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        approvedByName: "Alex Rivera",
        mobile: "+15550006666",
        reference: "Public opt-in estimate ready",
        consent: true
      })
    });

    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    // The API surface is unaffected by encryption-at-rest: callers still see
    // plaintext.
    assert.equal(approvalBody.smsConsent?.status, "approved");
    assert.equal(approvalBody.smsConsent?.requestedPhone, "+15550006666");

    const registryFilePath = `${backend.workspace.dataFile}.sms-consents.json`;
    const registryFileStat = await stat(registryFilePath);
    assert.equal(registryFileStat.mode & 0o777, 0o600);

    const registryStore = JSON.parse(await readFile(registryFilePath, "utf8"));
    // The client-facing response never exposes the registry's tokenHash (by
    // design), so locate the single record this test created instead.
    const storedConsent = registryStore.consents.find(
      (entry) => entry.orgId === "org-demo" && entry.status === "approved"
    );
    assert.ok(storedConsent);
    assert.equal(storedConsent.orgId, "org-demo");
    assert.equal(storedConsent.requestedPhone.startsWith("enc_v1:"), true);
    assert.equal(storedConsent.approvedByName.startsWith("enc_v1:"), true);
    assert.notEqual(storedConsent.requestedPhone, "5550006666");

    const decryptField = (fieldPath) =>
      decryptSensitiveFieldForTest(storedConsent[fieldPath], "integration-test-consent-encryption-key", {
        aad: buildConsentFieldAadForTest({ orgId: "org-demo", tokenHash: storedConsent.tokenHash, fieldPath })
      });
    assert.equal(decryptField("requestedPhone"), "5550006666");
    assert.equal(decryptField("approvedByName"), "Alex Rivera");
  } finally {
    await backend.stop();
    await twilio.close();
  }
});

test("a job-linked sms consent approval encrypts PII on both the job record and the registry at rest, concurrently", async () => {
  // A job-linked consent approval (via job-send's issued token, unlike the
  // org-wide public opt-in above) writes the same approval PII to *two*
  // stores in one request: job.smsConsent on the job record, and the
  // SMS-consent registry (Backend H9, PR #50). Both must end up encrypted
  // at rest, under their own AAD binding, from the same request.
  const twilio = await startTwilioCaptureServer();
  const job = makeJob("job-linked-sms-consent-encrypted", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Job-linked consent encrypted at rest",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000",
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: twilio.url,
      TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL: "https://tradeflow.test/sms-consent",
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal",
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-concurrent-encryption-key"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "job-linked-consent-encrypted-send-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: "Estimate ready."
      })
    });
    assert.equal(sendResponse.status, 200);
    assert.equal(twilio.requests.length, 1);
    const consentText = new URLSearchParams(twilio.requests[0].body).get("Body") || "";
    const consentUrlMatch = consentText.match(/https:\/\/tradeflow\.test\/sms-consent\?[^\s]+/);
    assert.ok(consentUrlMatch);
    const consentToken = new URL(consentUrlMatch[0]).searchParams.get("token");
    assert.ok(consentToken);

    const approvalResponse = await fetch(
      `${backend.baseUrl}/api/sms-consents?token=${encodeURIComponent(consentToken)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approvedByName: "Alex Rivera",
          approvalNote: "Approved from the job link",
          mobile: "+15550006666",
          consent: true
        })
      }
    );
    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    // The API surface stays plaintext regardless of encryption-at-rest.
    assert.equal(approvalBody.smsConsent?.status, "approved");
    assert.equal(approvalBody.smsConsent?.requestedPhone, "+15550006666");
    assert.equal(approvalBody.smsConsent?.approvedByName, "Alex Rivera");

    // 1. The job record's own smsConsent PII is encrypted at rest. In
    // journal storage mode, ordinary writes land in the WAL (the snapshot
    // file is only rewritten on checkpoint), so read the durable record back
    // from the WAL's last matching upsert entry rather than the snapshot.
    const walText = await readFile(`${backend.workspace.dataFile}.wal.jsonl`, "utf8");
    const walEntries = walText
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const storedJobEntry = walEntries
      .filter((entry) => entry.type === "upsert" && entry.record?.job?.id === job.id)
      .at(-1);
    assert.ok(storedJobEntry);
    for (const fieldPath of ["requestedPhone", "approvedByName", "approvalNote", "note"]) {
      assert.equal(
        storedJobEntry.record.job.smsConsent[fieldPath].startsWith("enc_v1:"),
        true,
        `job.smsConsent.${fieldPath} should be encrypted`
      );
    }
    // The job store keeps the E.164-formatted recipient (as job-send.js
    // issued it); the registry below normalizes to digits-only. Same PII,
    // two independently-encrypted representations.
    assert.equal(
      decryptSensitiveFieldForTest(
        storedJobEntry.record.job.smsConsent.requestedPhone,
        "integration-test-concurrent-encryption-key",
        {
          aad: buildSensitiveFieldAadForTest({
            orgId: "org-demo",
            jobId: job.id,
            fieldPath: "smsConsent.requestedPhone"
          })
        }
      ),
      "+15550006666"
    );

    // 2. The registry's independent copy of the same approval is *also*
    // encrypted at rest, under its own (orgId, tokenHash, fieldPath) AAD.
    const registryFilePath = `${backend.workspace.dataFile}.sms-consents.json`;
    const registryStore = JSON.parse(await readFile(registryFilePath, "utf8"));
    const storedConsent = registryStore.consents.find((entry) => entry.orgId === "org-demo");
    assert.ok(storedConsent);
    for (const fieldPath of ["requestedPhone", "approvedByName", "approvalNote", "note"]) {
      assert.equal(
        storedConsent[fieldPath].startsWith("enc_v1:"),
        true,
        `registry.${fieldPath} should be encrypted`
      );
    }
    assert.equal(
      decryptSensitiveFieldForTest(storedConsent.requestedPhone, "integration-test-concurrent-encryption-key", {
        aad: buildConsentFieldAadForTest({
          orgId: "org-demo",
          tokenHash: storedConsent.tokenHash,
          fieldPath: "requestedPhone"
        })
      }),
      "5550006666"
    );
  } finally {
    await backend.stop();
    await twilio.close();
  }
});
