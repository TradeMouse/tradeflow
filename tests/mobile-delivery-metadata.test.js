import test from "node:test";
import assert from "node:assert/strict";
import { buildDeliveryMetadataView } from "../apps/mobile/src/ui/delivery-metadata.js";

test("returns null when delivery payload is absent", () => {
  assert.equal(buildDeliveryMetadataView(null), null);
  assert.equal(buildDeliveryMetadataView(undefined), null);
});

test("normalizes delivery metadata for detail-screen rendering", () => {
  const view = buildDeliveryMetadataView({
    status: "sent",
    channel: "sms",
    recipient: "+15550001234",
    idempotencyKey: "mobile-send-job-abc-123",
    attemptCount: 2,
    lastAttemptAt: "2026-05-18T01:57:37.552Z",
    attempts: [
      {
        attemptNumber: 1,
        provider: "simulated"
      },
      {
        attemptNumber: 2,
        provider: "simulated"
      }
    ]
  });

  assert.equal(view.status, "sent");
  assert.equal(view.channel, "sms");
  assert.equal(view.recipient, "+15550001234");
  assert.equal(view.idempotencyKey, "mobile-send-job-abc-123");
  assert.equal(view.attemptCount, 2);
  assert.equal(view.provider, "simulated");
  assert.equal(view.lastAttemptAt, "2026-05-18T01:57:37.552Z");
});

test("falls back to attempt-derived fields when top-level values are missing", () => {
  const view = buildDeliveryMetadataView({
    attempts: [
      {
        attemptedAt: "2026-05-18T01:58:00.000Z",
        provider: "simulated"
      }
    ]
  });

  assert.equal(view.status, "unknown");
  assert.equal(view.channel, "unknown");
  assert.equal(view.recipient, "unknown");
  assert.equal(view.attemptCount, 1);
  assert.equal(view.provider, "simulated");
  assert.equal(view.lastAttemptAt, "2026-05-18T01:58:00.000Z");
});

test("preserves multi-target delivery metadata for rendering", () => {
  const view = buildDeliveryMetadataView({
    status: "sent",
    channel: "multi",
    recipient: "+15550001234, customer@example.com",
    targetCount: 2,
    targets: [
      {
        channel: "sms",
        recipient: "+15550001234",
        status: "sent",
        provider: "twilio",
        attemptedAt: "2026-05-18T01:57:30.000Z"
      },
      {
        channel: "email",
        recipient: "customer@example.com",
        status: "sent",
        provider: "resend",
        attemptedAt: "2026-05-18T01:57:31.000Z"
      }
    ],
    attempts: [
      {
        attemptNumber: 1,
        provider: "multi"
      }
    ]
  });

  assert.equal(view.channel, "multi");
  assert.equal(view.targetCount, 2);
  assert.equal(view.targets.length, 2);
  assert.equal(view.targets[0].channel, "sms");
  assert.equal(view.targets[1].channel, "email");
});

test("normalizes customer sign-off aliases and timestamps", () => {
  const view = buildDeliveryMetadataView(null, {
    state: "accepted",
    approvalNote: " Looks good ",
    requestedAt: "not-a-date",
    viewed_at: "2026-07-03T08:30:00-07:00",
    approved_at: "2026-07-03T08:45:00-07:00",
    expires_at: "2026-07-10T08:45:00-07:00"
  });

  assert.equal(view.status, "unknown");
  assert.equal(view.customerSignOff.status, "signed_off");
  assert.equal(view.customerSignOff.statusLabel, "Signed off");
  assert.equal(view.customerSignOff.note, "Looks good");
  assert.equal(view.customerSignOff.createdAt, "not-a-date");
  assert.equal(view.customerSignOff.viewedAt, "2026-07-03T15:30:00.000Z");
  assert.equal(view.customerSignOff.signedOffAt, "2026-07-03T15:45:00.000Z");
  assert.equal(view.customerSignOff.expiresAt, "2026-07-10T15:45:00.000Z");
});

test("normalizes sms consent aliases and pending consent delivery status", () => {
  const view = buildDeliveryMetadataView({
    status: "pending_consent",
    channel: "sms",
    recipient: "+15550001111",
    smsConsent: {
      status: "requested",
      requested_at: "2026-07-03T08:30:00-07:00",
      updated_at: "2026-07-03T08:35:00-07:00",
      requestedPhone: "+15550001111",
      note: "Reply yes to consent"
    }
  });

  assert.equal(view.status, "pending_consent");
  assert.equal(view.smsConsent.status, "requested");
  assert.equal(view.smsConsent.statusLabel, "Requested");
  assert.equal(view.smsConsent.requestedAt, "2026-07-03T15:30:00.000Z");
  assert.equal(view.smsConsent.updatedAt, "2026-07-03T15:35:00.000Z");
  assert.equal(view.smsConsent.requestedPhone, "+15550001111");
});

test("filters unusable targets and falls back to customer sign-off from delivery", () => {
  const view = buildDeliveryMetadataView({
    channel: "sms",
    recipient: "+15550001111",
    targets: [
      null,
      { channel: "sms", recipient: "  " },
      {
        channel: " sms ",
        recipient: " +15550001111 ",
        status: " sent ",
        providerStatus: " queued ",
        providerMessageId: " SM123 ",
        lastError: " transient ",
        idempotencyKey: " key-1 ",
        attemptedAt: "bad-date"
      }
    ],
    customerSignOff: {
      status: "mystery",
      updated_at: "2026-07-03T10:00:00-07:00"
    }
  });

  assert.equal(view.targets.length, 1);
  assert.equal(view.targetCount, 1);
  assert.equal(view.targets[0].channel, "sms");
  assert.equal(view.targets[0].recipient, "+15550001111");
  assert.equal(view.targets[0].providerStatus, "queued");
  assert.equal(view.targets[0].providerMessageId, "SM123");
  assert.equal(view.targets[0].error, "transient");
  assert.equal(view.targets[0].attemptedAt, "bad-date");
  assert.equal(view.customerSignOff.status, "mystery");
  assert.equal(view.customerSignOff.statusLabel, "Unknown");
  assert.equal(view.customerSignOff.updatedAt, "2026-07-03T17:00:00.000Z");
});
