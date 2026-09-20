import assert from "node:assert/strict";
import test from "node:test";

import { createDeliveryPipeline } from "../apps/backend/src/delivery-pipeline.js";

function makeJsonResponse(ok, status, payload) {
  return {
    ok,
    status,
    text: async () => JSON.stringify(payload)
  };
}

test("delivery pipeline falls back to simulated send when config is missing", async () => {
  let fetchCalled = false;
  const pipeline = createDeliveryPipeline({
    env: {},
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called in fallback mode");
    }
  });

  const readiness = pipeline.getReadinessSnapshot();
  assert.equal(readiness.strictMode, false);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.sms.provider, "simulated");
  assert.equal(readiness.email.provider, "simulated");
  assert.deepEqual(readiness.sms.missing, [
    "TRADEFLOW_SMS_TWILIO_ACCOUNT_SID",
    "TRADEFLOW_SMS_TWILIO_FROM_NUMBER",
    "TRADEFLOW_SMS_TWILIO_API_KEY_SID+TRADEFLOW_SMS_TWILIO_API_KEY_SECRET or TRADEFLOW_SMS_TWILIO_AUTH_TOKEN"
  ]);
  assert.deepEqual(readiness.email.missing, [
    "TRADEFLOW_EMAIL_RESEND_API_KEY",
    "TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS"
  ]);

  const result = await pipeline.send({
    channel: "sms",
    recipient: "+15550001111",
    message: "Approve and send",
    idempotencyKey: "fallback-send-key",
    job: { customer: { name: "Alex" }, tradeType: "estimate" }
  });

  assert.equal(fetchCalled, false);
  assert.equal(result.ok, true);
  assert.equal(result.provider, "simulated");
  assert.equal(result.channel, "sms");
  assert.equal(result.providerStatus, "sent");
  assert.match(result.providerMessageId, /^sim_/);
});

test("delivery pipeline sends SMS through Twilio when configured", async () => {
  const calls = [];
  const job = {
    id: "job-sms-1",
    customer: { name: "Alex", address: "42 Service Lane" },
    tradeType: "estimate",
    summary: "Replace the damaged valve and verify pressure.",
    lineItems: [
      { description: "Valve replacement", quantity: 1, unitPrice: 125, total: 125 },
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 }
    ],
    customerSignOff: {
      signOffUrl: "https://customer.tradeflow.test/signoff?token=sms-token-1"
    },
    recommendedFollowUp: "Review the estimate and approve when ready."
  };
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM1234567890",
        status: "queued"
      });
    }
  });

  const result = await pipeline.send({
    channel: "sms",
    recipient: "+15550002222",
    message: "Approved estimate attached.",
    idempotencyKey: "sms-key-1",
    job
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC1234567890/Messages.json");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, `Basic ${Buffer.from("AC1234567890:twilio-secret", "utf8").toString("base64")}`);
  assert.equal(calls[0].init.headers["Content-Type"], "application/x-www-form-urlencoded;charset=UTF-8");
  assert.equal(calls[0].init.headers["X-Tradeflow-Idempotency-Key"], "sms-key-1");

  const formBody = new URLSearchParams(String(calls[0].init.body));
  assert.equal(formBody.get("From"), "+15551234567");
  assert.equal(formBody.get("To"), "+15550002222");
  assert.equal(
    formBody.get("Body"),
    [
      "Tradeflow estimate for Alex",
      "Site: 42 Service Lane",
      "Summary: Replace the damaged valve and verify pressure.",
      "Line items:\n- Valve replacement: 1 x $125.00 = $125.00\n- Labor: 1.50 x $95.00 = $142.50",
      "Estimate total: $267.50",
      "Review and sign off: https://customer.tradeflow.test/signoff?token=sms-token-1",
      "Recommended follow-up: Review the estimate and approve when ready.",
      "Customer message:\nApproved estimate attached."
    ].join("\n\n")
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "SM1234567890");
  assert.equal(result.statusCode, 201);
});

test("delivery pipeline cleans formatted US phone numbers to E.164 before Twilio send", async () => {
  const calls = [];
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM9988776655",
        status: "queued"
      });
    }
  });

  const result = await pipeline.send({
    channel: "sms",
    recipient: "(602) 210-0424",
    message: "Estimate ready.",
    idempotencyKey: "sms-key-format-clean",
    job: { customer: { name: "Nicholas" }, tradeType: "plumbing" }
  });

  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  const formBody = new URLSearchParams(String(calls[0].init.body));
  assert.equal(formBody.get("To"), "+16022100424");
});

test("delivery pipeline sends SMS through Twilio API key auth when configured", async () => {
  const calls = [];
  const job = {
    id: "job-sms-2",
    customer: { name: "Casey", address: "118 Oak Street" },
    tradeType: "estimate",
    summary: "Replace the shutoff valve and flush the system.",
    lineItems: [
      { description: "Shutoff valve", quantity: 1, unitPrice: 80, total: 80 },
      { description: "Labor", quantity: 2, unitPrice: 95, total: 190 }
    ],
    customerSignOff: {
      signOffUrl: "https://customer.tradeflow.test/signoff?token=sms-token-2"
    },
    recommendedFollowUp: "Schedule installation for next week."
  };
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_API_KEY_SID: "SK1234567890",
      TRADEFLOW_SMS_TWILIO_API_KEY_SECRET: "twilio-api-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM9876543210",
        status: "queued"
      });
    }
  });

  const result = await pipeline.send({
    channel: "sms",
    recipient: "+15550003333",
    message: "Approved estimate attached.",
    idempotencyKey: "sms-key-2",
    job
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC1234567890/Messages.json");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(
    calls[0].init.headers.Authorization,
    `Basic ${Buffer.from("SK1234567890:twilio-api-secret", "utf8").toString("base64")}`
  );
  assert.equal(calls[0].init.headers["Content-Type"], "application/x-www-form-urlencoded;charset=UTF-8");
  assert.equal(calls[0].init.headers["X-Tradeflow-Idempotency-Key"], "sms-key-2");

  const formBody = new URLSearchParams(String(calls[0].init.body));
  assert.equal(formBody.get("From"), "+15551234567");
  assert.equal(formBody.get("To"), "+15550003333");
  assert.equal(
    formBody.get("Body"),
    [
      "Tradeflow estimate for Casey",
      "Site: 118 Oak Street",
      "Summary: Replace the shutoff valve and flush the system.",
      "Line items:\n- Shutoff valve: 1 x $80.00 = $80.00\n- Labor: 2 x $95.00 = $190.00",
      "Estimate total: $270.00",
      "Review and sign off: https://customer.tradeflow.test/signoff?token=sms-token-2",
      "Recommended follow-up: Schedule installation for next week.",
      "Customer message:\nApproved estimate attached."
    ].join("\n\n")
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "SM9876543210");
  assert.equal(result.statusCode, 201);
});

test("delivery pipeline expands Twilio Accounts base URL to the Messages endpoint", async () => {
  const calls = [];
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: "https://api.twilio.com/2010-04-01/Accounts"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM222233334444",
        status: "queued"
      });
    }
  });

  const result = await pipeline.send({
    channel: "sms",
    recipient: "+15550004444",
    message: "Estimate ready.",
    idempotencyKey: "sms-base-url-key",
    job: { id: "job-sms-base-url", customer: { name: "Alex" }, tradeType: "estimate" }
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC1234567890/Messages.json");
  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
});

test("delivery pipeline expands Twilio account URL to the Messages endpoint", async () => {
  const calls = [];
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: "https://api.twilio.com/2010-04-01/Accounts/AC1234567890"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM333344445555",
        status: "queued"
      });
    }
  });

  const result = await pipeline.send({
    channel: "sms",
    recipient: "+15550005555",
    message: "Estimate ready.",
    idempotencyKey: "sms-account-url-key",
    job: { id: "job-sms-account-url", customer: { name: "Casey" }, tradeType: "estimate" }
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC1234567890/Messages.json");
  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
});

test("delivery pipeline sends email through Resend when configured", async () => {
  const calls = [];
  const job = {
    id: "job-email-1",
    customer: { name: "Sam", address: "8 Pine Court" },
    tradeType: "estimate",
    summary: "Replace the disposer and verify the sink drain.",
    lineItems: [
      { description: "Disposer", quantity: 1, unitPrice: 190, total: 190 },
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 }
    ],
    customerSignOff: {
      signOffUrl: "https://customer.tradeflow.test/signoff?token=email-token-1"
    },
    recommendedFollowUp: "Confirm approval before Friday."
  };
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_EMAIL_RESEND_API_KEY: "re_abc123",
      TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS: "Tradeflow <no-reply@tradeflow.com>"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 202, {
        id: "email_123",
        status: "queued"
      });
    }
  });

  const result = await pipeline.send({
    channel: "email",
    recipient: "customer@example.com",
    message: "Estimate attached.",
    idempotencyKey: "email-key-1",
    job
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer re_abc123");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  // Resend's API honors this header for real provider-side idempotency
  // (unlike Twilio's Messages API, which has no equivalent) -- a retried
  // send with the same key returns the original result instead of
  // delivering a duplicate email.
  assert.equal(calls[0].init.headers["Idempotency-Key"], "email-key-1");
  assert.equal(calls[0].init.headers["X-Tradeflow-Idempotency-Key"], "email-key-1");

  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.from, "Tradeflow <no-reply@tradeflow.com>");
  assert.deepEqual(body.to, ["customer@example.com"]);
  assert.equal(body.subject, "Tradeflow estimate for Sam");
  assert.equal(
    body.text,
    [
      "Tradeflow estimate for Sam",
      "Site: 8 Pine Court",
      "Summary: Replace the disposer and verify the sink drain.",
      "Line items:\n- Disposer: 1 x $190.00 = $190.00\n- Labor: 1.50 x $95.00 = $142.50",
      "Estimate total: $332.50",
      "Review and sign off: https://customer.tradeflow.test/signoff?token=email-token-1",
      "Reply if you would like to review the estimate.",
      "Recommended follow-up: Confirm approval before Friday.",
      "Customer message:\nEstimate attached."
    ].join("\n\n")
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "resend");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "email_123");
  assert.equal(result.statusCode, 202);
});

test("delivery pipeline renders a customer-facing SMS summary when message is blank", async () => {
  const calls = [];
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM2222222222",
        status: "queued"
      });
    }
  });

  const job = {
    id: "job-sms-template",
    customer: { name: "Alex Rivera" },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 },
      { description: "Parts and materials", quantity: 1, unitPrice: 28.5, total: 28.5 }
    ],
    customerSignOff: {
      signOffUrl: "https://customer.tradeflow.test/signoff?token=sms-template-token"
    },
    recommendedFollowUp: "Check pressure next visit"
  };

  const result = await pipeline.send({
    channel: "sms",
    recipient: "+15550004444",
    message: "",
    idempotencyKey: "sms-template-key-1",
    job
  });

  const formBody = new URLSearchParams(String(calls[0].init.body));
  assert.equal(
    formBody.get("Body"),
    [
      "Tradeflow estimate for Alex Rivera",
      "Summary: Completed faucet repair",
      "Line items:\n- Labor: 1.50 x $95.00 = $142.50\n- Parts and materials: 1 x $28.50 = $28.50",
      "Estimate total: $171.00",
      "Review and sign off: https://customer.tradeflow.test/signoff?token=sms-template-token",
      "Recommended follow-up: Check pressure next visit"
    ].join("\n\n")
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "SM2222222222");
});

test("delivery pipeline renders a customer-facing email summary when message is blank", async () => {
  const calls = [];
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_EMAIL_RESEND_API_KEY: "re_abc123",
      TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS: "Tradeflow <no-reply@tradeflow.com>"
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(true, 202, {
        id: "email_456",
        status: "queued"
      });
    }
  });

  const job = {
    id: "job-email-template",
    customer: { name: "Sam Taylor" },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 },
      { description: "Parts and materials", quantity: 1, unitPrice: 28.5, total: 28.5 }
    ],
    customerSignOff: {
      signOffUrl: "https://customer.tradeflow.test/signoff?token=email-template-token"
    },
    recommendedFollowUp: "Check pressure next visit"
  };

  const result = await pipeline.send({
    channel: "email",
    recipient: "customer@example.com",
    message: "",
    idempotencyKey: "email-template-key-1",
    job
  });

  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.subject, "Tradeflow estimate for Sam Taylor");
  assert.equal(
    body.text,
    [
      "Tradeflow estimate for Sam Taylor",
      "Summary: Completed faucet repair",
      "Line items:\n- Labor: 1.50 x $95.00 = $142.50\n- Parts and materials: 1 x $28.50 = $28.50",
      "Estimate total: $171.00",
      "Review and sign off: https://customer.tradeflow.test/signoff?token=email-template-token",
      "Reply if you would like to review the estimate.",
      "Recommended follow-up: Check pressure next visit"
    ].join("\n\n")
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "resend");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "email_456");
});

test("strict delivery readiness requires both sms and email configuration", async () => {
  const pipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_DELIVERY_STRICT_MODE: "true",
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC123",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567"
    },
    fetchImpl: async () => makeJsonResponse(true, 200, {})
  });

  const readiness = pipeline.getReadinessSnapshot();
  assert.equal(readiness.strictMode, true);
  assert.equal(readiness.ready, false);
  assert.equal(readiness.sms.configured, true);
  assert.equal(readiness.email.configured, false);
  assert.deepEqual(readiness.sms.missing, []);
  assert.deepEqual(readiness.email.missing, [
    "TRADEFLOW_EMAIL_RESEND_API_KEY",
    "TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS"
  ]);
});

test("delivery pipeline renders a consent request body for first-time sms sends", async () => {
  const smsCalls = [];
  const smsPipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567"
    },
    fetchImpl: async (url, init) => {
      smsCalls.push({ url, init });
      return makeJsonResponse(true, 201, {
        sid: "SM-consent-1",
        status: "queued"
      });
    }
  });
  const smsJob = {
    id: "job-sms-consent",
    customer: { name: "Alex Rivera" },
    tradeType: "estimate",
    summary: "Estimate ready for review.",
    lineItems: [],
    customerSignOff: {
      signOffUrl: "https://customer.tradeflow.test/signoff?token=sms-consent-token"
    }
  };

  const smsResult = await smsPipeline.send({
    channel: "sms",
    recipient: "+15550009999",
    message: "",
    deliveryMode: "sms_consent_request",
    smsConsentUrl: "https://tradeflow.test/sms-consent",
    idempotencyKey: "sms-consent-key-1",
    job: smsJob
  });

  assert.equal(smsCalls.length, 1);
  const smsFormBody = new URLSearchParams(String(smsCalls[0].init.body));
  assert.equal(
    smsFormBody.get("Body"),
    [
      "TradeFlow text consent needed for Alex Rivera.",
      "Review and consent here: https://tradeflow.test/sms-consent"
    ].join("\n\n")
  );
  assert.equal(smsResult.ok, true);
  assert.equal(smsResult.provider, "twilio");
  assert.equal(smsResult.providerMessageId, "SM-consent-1");

  const emailCalls = [];
  const emailPipeline = createDeliveryPipeline({
    env: {
      TRADEFLOW_EMAIL_RESEND_API_KEY: "re_abc123",
      TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS: "Tradeflow <no-reply@tradeflow.com>"
    },
    fetchImpl: async (url, init) => {
      emailCalls.push({ url, init });
      return makeJsonResponse(true, 202, {
        id: "email-consent-1",
        status: "queued"
      });
    }
  });

  const emailResult = await emailPipeline.send({
    channel: "email",
    recipient: "customer@example.com",
    message: "",
    smsConsentUrl: "https://tradeflow.test/sms-consent",
    idempotencyKey: "email-consent-key-1",
    job: smsJob
  });

  assert.equal(emailCalls.length, 1);
  const emailBody = JSON.parse(emailCalls[0].init.body);
  assert.equal(emailBody.text.includes("TradeFlow text consent needed for Alex Rivera."), false);
  assert.equal(emailResult.ok, true);
  assert.equal(emailResult.provider, "resend");
  assert.equal(emailResult.providerMessageId, "email-consent-1");
});
