import test from "node:test";
import assert from "node:assert/strict";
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

test("uses guided create-job fallback for uncategorized guided intake errors", () => {
  const message = toUserFacingErrorMessage(
    { name: "Error", message: "Unexpected guided branch", status: NaN },
    { context: "create_job_guided" }
  );

  assert.equal(message, "Couldn't create this job from guided intake. Please retry.");
});
