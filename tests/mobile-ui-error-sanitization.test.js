import test from "node:test";
import assert from "node:assert/strict";
import { toUserFacingErrorMessage } from "../apps/mobile/src/ui/user-facing-error.js";

test("maps insecure backend-url errors to safe configuration guidance", () => {
  const message = toUserFacingErrorMessage(
    { name: "ApiError", status: 400, message: "Insecure backend URL blocked. Use https for non-localhost backends." },
    { context: "jobs_list" }
  );

  assert.equal(message, "Backend connection settings are invalid or not allowed. Update base URL and retry.");
  assert.equal(message.toLowerCase().includes("non-localhost"), false);
});

test("maps approve/send failures with approved job context to safe message", () => {
  const message = toUserFacingErrorMessage(
    { name: "ApiError", status: 503, message: "openai_timeout", approvedJob: { id: "job-1" } },
    { context: "approve_send" }
  );

  assert.equal(message, "Job approved, but send is temporarily unavailable. Please retry.");
  assert.equal(message.toLowerCase().includes("openai_timeout"), false);
});

test("maps network-like errors without backend internals", () => {
  const message = toUserFacingErrorMessage(
    new TypeError("Network request failed while contacting internal endpoint"),
    { context: "voice_capture" }
  );

  assert.equal(message, "Cannot reach backend right now. Check network and backend availability.");
  assert.equal(message.toLowerCase().includes("internal endpoint"), false);
});

test("falls back to context default for uncategorized errors", () => {
  const message = toUserFacingErrorMessage(
    { name: "Error", message: "Unexpected runtime branch", status: NaN },
    { context: "photo_capture" }
  );

  assert.equal(message, "Could not attach photo. Please retry.");
});
