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

test("bootstrap access code parser returns empty string for missing input", () => {
  assert.equal(parseBootstrapAccessCode("   "), "");
});
