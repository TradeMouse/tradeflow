import test from "node:test";
import assert from "node:assert/strict";
import { createBackendObservability, inferRoutePattern } from "../apps/backend/src/observability.js";

test("inferRoutePattern preserves known routes and bounds unknown routes", () => {
  assert.equal(inferRoutePattern("GET", "/health"), "/health");
  assert.equal(inferRoutePattern("GET", "/health/ready"), "/health/ready");
  assert.equal(inferRoutePattern("GET", "/api/jobs/job-123"), "/api/jobs/:id");
  assert.equal(inferRoutePattern("POST", "/api/jobs/job-123/send"), "/api/jobs/:id/send");
  assert.equal(inferRoutePattern("GET", "/api/media/org-demo/photo.jpg"), "/api/media/:orgId/:file");
  assert.equal(inferRoutePattern("GET", "/unrecognized/path/value"), "/_unknown");
});

test("http metrics cardinality stays bounded for repeated unknown paths", () => {
  const observability = createBackendObservability({
    emitLog: () => {}
  });

  for (let i = 0; i < 120; i += 1) {
    const pathname = `/random-${i}-${Math.random().toString(16).slice(2)}/leaf-${Date.now()}-${i}`;
    const route = inferRoutePattern("GET", pathname);
    const requestContext = observability.createRequestContext(
      {
        method: "GET",
        headers: {}
      },
      {
        route,
        path: pathname
      }
    );

    observability.recordHttpRequest({
      requestContext,
      route,
      statusCode: 404,
      durationMs: 1.25
    });
  }

  const snapshot = observability.snapshot();
  const routeKeys = Object.keys(snapshot.http);
  assert.equal(routeKeys.length, 1);
  assert.equal(routeKeys[0], "GET /_unknown");
  assert.equal(snapshot.http["GET /_unknown"]?.total, 120);
});

test("structured logging allowlist drops sensitive and unknown payload fields", () => {
  const entries = [];
  const observability = createBackendObservability({
    now: () => "2026-05-20T00:00:00.000Z",
    emitLog: (_eventLevel, serialized) => {
      entries.push(JSON.parse(serialized));
    }
  });

  observability.log("warn", "provider_transcription_failed", {
    requestId: "req-log-123",
    orgId: "org-demo",
    reason: "Provider Timeout",
    statusCode: 502,
    transcript: "customer transcript should not be logged",
    customer: {
      name: "Sensitive Customer"
    },
    message: "sensitive message should not be logged",
    authorization: "Bearer secret-token",
    body: {
      token: "never-log"
    },
    apiToken: "never-log",
    randomField: "drop-this-field"
  });

  assert.equal(entries.length, 1);
  const payload = entries[0];

  assert.equal(payload.ts, "2026-05-20T00:00:00.000Z");
  assert.equal(payload.level, "warn");
  assert.equal(payload.service, "tradeflow-backend");
  assert.equal(payload.event, "provider_transcription_failed");
  assert.equal(payload.requestId, "req-log-123");
  assert.equal(payload.orgId, "org-demo");
  assert.equal(payload.reason, "provider_timeout");
  assert.equal(payload.statusCode, 502);

  assert.equal(Object.hasOwn(payload, "transcript"), false);
  assert.equal(Object.hasOwn(payload, "customer"), false);
  assert.equal(Object.hasOwn(payload, "message"), false);
  assert.equal(Object.hasOwn(payload, "authorization"), false);
  assert.equal(Object.hasOwn(payload, "body"), false);
  assert.equal(Object.hasOwn(payload, "apiToken"), false);
  assert.equal(Object.hasOwn(payload, "randomField"), false);
});
