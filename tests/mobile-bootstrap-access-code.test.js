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
  // "token=%E0%A4%A" has no URL/scheme anywhere in it - it's indistinguishable
  // from a real, bare access code that happens to start with "token=". See
  // the M17 regression test below: extraction is only attempted when the
  // input actually contains a scheme separator, so a plain string like this
  // is treated as a literal code and returned unchanged, not truncated to
  // whatever follows the "=".
  assert.equal(parseBootstrapAccessCode("token=%E0%A4%A"), "token=%E0%A4%A");
});

test("bootstrap access code parser ignores malformed invite urls without query codes", () => {
  assert.equal(parseBootstrapAccessCode("https://%zz"), "https://%zz");
});

test("bootstrap access code parser returns empty string for missing input", () => {
  assert.equal(parseBootstrapAccessCode("   "), "");
});

test("bootstrap access code parser does not truncate a raw (non-URL) code that happens to contain 'code=' (M17)", () => {
  // Regression test for a nit deferred from PR #51: "access-code parsing
  // truncates a code that happens to contain `code=`." extractAccessCodeFromText
  // fired its accessCode/inviteCode/joinCode/code/token=<value> regex against
  // *any* input, including a bare, pasted access code that was never part of
  // an invite link at all. A literal token starting with "code=" (or
  // containing "?code=", "&code=", "#code=", etc.) was silently truncated to
  // whatever followed the "=", discarding the rest of the real code and
  // producing a value that will never match what the backend issued.
  assert.equal(parseBootstrapAccessCode("code=ABCDEF123456"), "code=ABCDEF123456");
  assert.equal(parseBootstrapAccessCode("crew-token=99887766"), "crew-token=99887766");
  assert.equal(parseBootstrapAccessCode("field#code=99"), "field#code=99");

  // Actual invite links/text (which do contain a URL) must still extract
  // correctly - this is what the heuristic exists for.
  assert.equal(
    parseBootstrapAccessCode("https://join.tradeflow.test/?code=invite-456"),
    "invite-456"
  );
  assert.equal(
    parseBootstrapAccessCode("Join here: https://join.tradeflow.test/#inviteCode=crew+one"),
    "crew one"
  );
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
