import test from "node:test";
import assert from "node:assert/strict";
import { parseBootstrapAccessCode } from "../apps/mobile/src/utils/bootstrap-access-code.js";

test("bootstrap access code parser keeps raw codes intact", () => {
  assert.equal(parseBootstrapAccessCode("access-code-123"), "access-code-123");
});

test("bootstrap access code parser extracts accessCode query parameter from invite links", () => {
  assert.equal(
    parseBootstrapAccessCode("https://join.tradeflow.test/?accessCode=invite-123"),
    "invite-123"
  );
});

test("bootstrap access code parser accepts alternate bootstrap query keys", () => {
  assert.equal(
    parseBootstrapAccessCode("https://join.tradeflow.test/?code=invite-456"),
    "invite-456"
  );
});

test("bootstrap access code parser extracts encoded codes from text and fragments", () => {
  assert.equal(
    parseBootstrapAccessCode("Join here: https://join.tradeflow.test/#inviteCode=crew+one"),
    "crew one"
  );
  assert.equal(parseBootstrapAccessCode("token=%E0%A4%A"), "%E0%A4%A");
});

test("bootstrap access code parser ignores malformed invite urls without query codes", () => {
  assert.equal(parseBootstrapAccessCode("https://%zz"), "https://%zz");
});

test("bootstrap access code parser returns empty string for missing input", () => {
  assert.equal(parseBootstrapAccessCode("   "), "");
});

test("bootstrap access code parser decodes encoded URL params and leaves unmatched URLs untouched", () => {
  assert.equal(
    parseBootstrapAccessCode("https://join.tradeflow.test/?token=crew%2Bone"),
    "crew+one"
  );
  assert.equal(
    parseBootstrapAccessCode("https://join.tradeflow.test/?accessCode=%E0%A4%A"),
    "%E0%A4%A"
  );
  assert.equal(
    parseBootstrapAccessCode("https://join.tradeflow.test/?foo=bar"),
    "https://join.tradeflow.test/?foo=bar"
  );
});
