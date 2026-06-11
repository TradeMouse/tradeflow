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
    job: { id: "job-sms-1", customer: { name: "Alex" }, tradeType: "estimate" }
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
  assert.equal(formBody.get("Body"), "Approved estimate attached.");

  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "SM1234567890");
  assert.equal(result.statusCode, 201);
});

test("delivery pipeline sends SMS through Twilio API key auth when configured", async () => {
  const calls = [];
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
    job: { id: "job-sms-2", customer: { name: "Casey" }, tradeType: "estimate" }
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
  assert.equal(formBody.get("Body"), "Approved estimate attached.");

  assert.equal(result.ok, true);
  assert.equal(result.provider, "twilio");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "SM9876543210");
  assert.equal(result.statusCode, 201);
});

test("delivery pipeline sends email through Resend when configured", async () => {
  const calls = [];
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
    job: { id: "job-email-1", customer: { name: "Sam" }, tradeType: "estimate" }
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer re_abc123");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.headers["X-Tradeflow-Idempotency-Key"], "email-key-1");

  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.from, "Tradeflow <no-reply@tradeflow.com>");
  assert.deepEqual(body.to, ["customer@example.com"]);
  assert.equal(body.subject, "Tradeflow estimate for Sam");
  assert.equal(body.text, "Estimate attached.");

  assert.equal(result.ok, true);
  assert.equal(result.provider, "resend");
  assert.equal(result.providerStatus, "queued");
  assert.equal(result.providerMessageId, "email_123");
  assert.equal(result.statusCode, 202);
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
});
