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
