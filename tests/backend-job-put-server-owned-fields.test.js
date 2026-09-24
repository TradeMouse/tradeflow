import test from "node:test";
import assert from "node:assert/strict";
import { authHeaders, startBackend } from "./helpers/backend-test-harness.js";
import { makeBackendJob as makeJob, makeCustomerSignOff } from "./helpers/job-fixtures.js";

function makeApprovedSmsConsent(requestedPhone, tokenHash = "sms-consent-token-hash") {
  return {
    tokenHash,
    issuedAt: "2026-05-14T00:00:00.000Z",
    expiresAt: "2026-05-21T00:00:00.000Z",
    status: "approved",
    requestedAt: "2026-05-14T00:00:00.000Z",
    approvedAt: "2026-05-14T00:05:00.000Z",
    approvedByName: "Alex Rivera",
    approvalNote: "Approved via SMS",
    note: "Approved via SMS",
    updatedAt: "2026-05-14T00:05:00.000Z",
    deliveryChannel: "sms",
    requestedPhone
  };
}

function makeSentDelivery(recipient = "+15550006666") {
  return {
    channel: "sms",
    recipient,
    status: "sent",
    provider: "simulated",
    providerStatus: "sent",
    providerStatusCode: 200,
    providerMessageId: "sim_delivery_1",
    firstAttemptAt: "2026-05-14T00:00:00.000Z",
    lastAttemptAt: "2026-05-14T00:00:00.000Z"
  };
}

async function putJob(baseUrl, jobId, payload) {
  const response = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "PUT",
    headers: authHeaders(),
    body: JSON.stringify(payload)
  });
  const body = await response.json();
  return { response, body };
}

async function getJob(baseUrl, jobId) {
  const response = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "GET",
    headers: authHeaders()
  });
  const body = await response.json();
  return { response, body };
}

test("an ordinary status-only PUT does not null out server-owned consent, sign-off, delivery, or deposit state", async () => {
  // Regression test for a critical data-loss bug: PUT /api/jobs/:id used to
  // upsert the client's payload verbatim with no merge against the stored
  // record, so any routine mobile status update that omitted
  // customerSignOff/smsConsent/delivery/deposit fields (as ordinary partial
  // updates do) silently wiped them - killing an already-issued customer
  // sign-off link, losing SMS consent state, losing the delivery audit
  // trail, and resetting deposit metadata to "none".
  const seededJob = makeJob("job-put-preserves-server-fields", {
    status: "approved",
    customerSignOff: makeCustomerSignOff({ tokenHash: "existing-signoff-token", status: "pending" }),
    smsConsent: makeApprovedSmsConsent("+15550006666"),
    delivery: makeSentDelivery("+15550006666"),
    depositRequested: true,
    depositAmount: 150,
    depositCurrency: "USD",
    depositStatus: "pending",
    depositProvider: "stripe",
    depositSessionId: "cs_test_123",
    depositCheckoutUrl: "https://checkout.stripe.test/cs_test_123",
    depositRequestedAt: "2026-05-14T00:00:00.000Z",
    depositUpdatedAt: "2026-05-14T00:00:00.000Z"
  });
  const backend = await startBackend({ seedJobs: [seededJob] });

  try {
    // A minimal, ordinary status-only update - exactly the shape a mobile
    // client sends when it only changed the job's operational status. It
    // does not (and should not need to) round-trip server-owned fields.
    const { response, body } = await putJob(backend.baseUrl, seededJob.id, {
      id: seededJob.id,
      customer: seededJob.customer,
      tradeType: seededJob.tradeType,
      laborRate: seededJob.laborRate,
      rawTranscript: seededJob.rawTranscript,
      photos: seededJob.photos,
      status: "scheduled",
      scheduledFor: "2026-06-01",
      assignedTo: "Crew A",
      summary: seededJob.summary,
      lineItems: seededJob.lineItems,
      recommendedFollowUp: seededJob.recommendedFollowUp,
      customerMessage: seededJob.customerMessage,
      createdAt: seededJob.createdAt
    });

    assert.equal(response.status, 200);
    assert.equal(body.job?.status, "scheduled");
    assert.equal(body.job?.customerSignOff?.tokenHash, "existing-signoff-token");
    assert.equal(body.job?.smsConsent?.status, "approved");
    assert.equal(body.job?.smsConsent?.requestedPhone, "+15550006666");
    assert.equal(body.job?.delivery?.status, "sent");
    assert.equal(body.job?.depositStatus, "pending");
    assert.equal(body.job?.depositSessionId, "cs_test_123");

    const loaded = await getJob(backend.baseUrl, seededJob.id);
    assert.equal(loaded.response.status, 200);
    assert.equal(loaded.body.job?.customerSignOff?.tokenHash, "existing-signoff-token");
    assert.equal(loaded.body.job?.smsConsent?.status, "approved");
    assert.equal(loaded.body.job?.delivery?.status, "sent");
    assert.equal(loaded.body.job?.depositStatus, "pending");
  } finally {
    await backend.stop();
  }
});

test("a PUT payload that explicitly clears server-owned fields (e.g. the estimate-revision flow) is still honored", async () => {
  // The fix must not regress the legitimate revision flow, which
  // deliberately PUTs delivery: null / customerSignOff: null to reopen a
  // sent/signed-off job for resend. Only *omitted* fields should be
  // preserved from the stored record - fields explicitly present in the
  // payload (even when null) reflect real client intent and must go
  // through.
  const seededJob = makeJob("job-put-explicit-clear-still-works", {
    status: "approved",
    customerSignOff: makeCustomerSignOff({ tokenHash: "old-token", status: "pending" }),
    smsConsent: makeApprovedSmsConsent("+15550006666"),
    delivery: makeSentDelivery("+15550006666")
  });
  const backend = await startBackend({ seedJobs: [seededJob] });

  try {
    const { response, body } = await putJob(backend.baseUrl, seededJob.id, {
      ...seededJob,
      status: "ready_for_review",
      delivery: null,
      customerSignOff: null
    });

    assert.equal(response.status, 200);
    assert.equal(body.job?.status, "ready_for_review");
    assert.equal(body.job?.delivery, null);
    assert.equal(body.job?.customerSignOff, null);
    // smsConsent was omitted from this payload entirely, so it must still
    // be preserved from the stored record.
    assert.equal(body.job?.smsConsent?.status, "approved");
  } finally {
    await backend.stop();
  }
});

test("an ordinary status-only PUT preserves encrypted-at-rest sms consent PII across the round trip", async () => {
  // Combines the server-owned-field preservation fix above with the
  // job.smsConsent encryption-at-rest feature: an ordinary status-only PUT
  // must still carry forward the stored (encrypted) smsConsent, and a
  // subsequent GET must still decrypt it back to plaintext for the caller.
  const seededJob = makeJob("job-put-preserves-encrypted-sms-consent", {
    status: "approved",
    smsConsent: makeApprovedSmsConsent("+15550006666")
  });
  const backend = await startBackend({
    seedJobs: [seededJob],
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-put-server-owned-key"
    }
  });

  try {
    const { response, body } = await putJob(backend.baseUrl, seededJob.id, {
      id: seededJob.id,
      customer: seededJob.customer,
      tradeType: seededJob.tradeType,
      laborRate: seededJob.laborRate,
      rawTranscript: seededJob.rawTranscript,
      photos: seededJob.photos,
      status: "scheduled",
      scheduledFor: "2026-06-01",
      assignedTo: "Crew A",
      summary: seededJob.summary,
      lineItems: seededJob.lineItems,
      recommendedFollowUp: seededJob.recommendedFollowUp,
      customerMessage: seededJob.customerMessage,
      createdAt: seededJob.createdAt
    });

    assert.equal(response.status, 200);
    assert.equal(body.job?.status, "scheduled");
    assert.equal(body.job?.smsConsent?.status, "approved");
    assert.equal(body.job?.smsConsent?.requestedPhone, "+15550006666");
    assert.equal(body.job?.smsConsent?.approvedByName, "Alex Rivera");

    const loaded = await getJob(backend.baseUrl, seededJob.id);
    assert.equal(loaded.body.job?.smsConsent?.status, "approved");
    assert.equal(loaded.body.job?.smsConsent?.requestedPhone, "+15550006666");
  } finally {
    await backend.stop();
  }
});

test("an ordinary status-only PUT preserves encrypted-at-rest customer sign-off PII across the round trip", async () => {
  // Same round-trip guarantee as the sms consent test above, for the
  // customer e-signature/estimate-approval surface: an ordinary status-only
  // PUT must carry forward the stored (encrypted) customerSignOff, and a
  // subsequent GET must still decrypt it back to plaintext for the caller.
  const seededJob = makeJob("job-put-preserves-encrypted-customer-signoff", {
    status: "approved",
    customerSignOff: makeCustomerSignOff({
      tokenHash: "encrypted-signoff-token",
      status: "approved",
      approvedAt: "2026-05-14T00:05:00.000Z",
      signedOffAt: "2026-05-14T00:05:00.000Z",
      approvedByName: "Jordan Lee",
      approvalNote: "Looks good to me",
      note: "Looks good to me"
    })
  });
  const backend = await startBackend({
    seedJobs: [seededJob],
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-put-server-owned-key"
    }
  });

  try {
    const { response, body } = await putJob(backend.baseUrl, seededJob.id, {
      id: seededJob.id,
      customer: seededJob.customer,
      tradeType: seededJob.tradeType,
      laborRate: seededJob.laborRate,
      rawTranscript: seededJob.rawTranscript,
      photos: seededJob.photos,
      status: "scheduled",
      scheduledFor: "2026-06-01",
      assignedTo: "Crew A",
      summary: seededJob.summary,
      lineItems: seededJob.lineItems,
      recommendedFollowUp: seededJob.recommendedFollowUp,
      customerMessage: seededJob.customerMessage,
      createdAt: seededJob.createdAt
    });

    assert.equal(response.status, 200);
    assert.equal(body.job?.status, "scheduled");
    assert.equal(body.job?.customerSignOff?.status, "approved");
    assert.equal(body.job?.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(body.job?.customerSignOff?.approvalNote, "Looks good to me");

    const loaded = await getJob(backend.baseUrl, seededJob.id);
    assert.equal(loaded.body.job?.customerSignOff?.status, "approved");
    assert.equal(loaded.body.job?.customerSignOff?.approvedByName, "Jordan Lee");
  } finally {
    await backend.stop();
  }
});

test("rejects an absurd laborRate/line-item price instead of persisting and later texting it to a customer", async () => {
  // Regression test for a low-severity correctness nit: money fields were
  // rounded but never range-checked, so a stray exponent (e.g. `1e21`) would
  // persist as-is and flow straight into outbound SMS/email bodies.
  const seededJob = makeJob("job-put-rejects-absurd-money", { status: "draft" });
  const backend = await startBackend({ seedJobs: [seededJob] });

  try {
    const { response, body } = await putJob(backend.baseUrl, seededJob.id, {
      ...seededJob,
      laborRate: 1e21
    });

    assert.equal(response.status, 422);
    assert.match(body.error || "", /invalid job payload/i);

    const loaded = await getJob(backend.baseUrl, seededJob.id);
    assert.equal(loaded.body.job?.laborRate, seededJob.laborRate);
  } finally {
    await backend.stop();
  }
});
