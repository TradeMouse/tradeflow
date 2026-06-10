import test from "node:test";
import assert from "node:assert/strict";
import { logUiError } from "../apps/mobile/src/ui/user-facing-error.js";
import { toUserFacingErrorMessage } from "../apps/mobile/src/ui/user-facing-error.js";

test("maps insecure backend-url errors to safe configuration guidance", () => {
  const message = toUserFacingErrorMessage(
    { name: "ApiError", status: 400, message: "Insecure backend URL blocked. Use https for non-localhost backends." },
    { context: "jobs_list" }
  );

  assert.equal(message, "Connection settings look invalid. Open Settings and try again.");
  assert.equal(message.toLowerCase().includes("non-localhost"), false);
});

test("maps approve/send failures with approved job context to safe message", () => {
  const message = toUserFacingErrorMessage(
    { name: "ApiError", status: 503, message: "openai_timeout", approvedJob: { id: "job-1" } },
    { context: "approve_send" }
  );

  assert.equal(message, "Job was approved, but send is temporarily unavailable. Please retry.");
  assert.equal(message.toLowerCase().includes("openai_timeout"), false);
});

test("maps network-like errors without backend internals", () => {
  const message = toUserFacingErrorMessage(
    new TypeError("Network request failed while contacting internal endpoint"),
    { context: "voice_capture" }
  );

  assert.equal(message, "Can't connect right now. Check your network and try again.");
  assert.equal(message.toLowerCase().includes("internal endpoint"), false);
});

test("surfaces sanitized backend detail for voice capture provider failures", () => {
  const message = toUserFacingErrorMessage(
    {
      name: "ApiError",
      status: 503,
      message: "Provider request failed",
      responseDetail: "deepgram_http_400"
    },
    { context: "voice_capture" }
  );

  assert.equal(message, "Voice processing failed: deepgram_http_400. Please retry.");
});

test("falls back to generic voice capture message when backend detail is not useful", () => {
  const message = toUserFacingErrorMessage(
    {
      name: "ApiError",
      status: 503,
      message: "Provider request failed",
      responseDetail: "Provider request failed"
    },
    { context: "voice_capture" }
  );

  assert.equal(message, "Voice processing is temporarily unavailable. Please retry.");
});

test("falls back to context default for uncategorized errors", () => {
  const message = toUserFacingErrorMessage(
    { name: "Error", message: "Unexpected runtime branch", status: NaN },
    { context: "photo_capture" }
  );

  assert.equal(message, "Couldn't add photo. Please retry.");
});

test("uses setup-specific fallback for connection-check context", () => {
  const message = toUserFacingErrorMessage(
    { name: "Error", message: "Unexpected setup branch", status: NaN },
    { context: "config_validate" }
  );

  assert.equal(message, "Couldn't verify setup. Check your info and try again.");
});

test("maps expired session errors to re-sign-in guidance", () => {
  const message = toUserFacingErrorMessage(
    { name: "ApiError", status: 401, message: "Session expired. Please sign in again." },
    { context: "jobs_list" }
  );

  assert.equal(message, "Your session expired. Sign in again to continue.");
});

test("logUiError redacts sensitive message details before console warning", () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);

  try {
    logUiError("jobs_list", {
      name: "ApiError",
      status: 400,
      message: "Bearer secret-token sent to https://backend.example/jobs/123",
      approvedJob: null
    });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], "[tradeflow-mobile][jobs_list]");
  assert.equal(warnings[0][1].message.includes("secret-token"), false);
  assert.equal(warnings[0][1].message.includes("backend.example"), false);
  assert.equal(warnings[0][1].message.includes("[redacted-url]"), true);
});
