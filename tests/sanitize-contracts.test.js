import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeString } from "../apps/backend/src/sanitize-string.js";
import {
  stringOrFallback,
  trimToEmpty,
  truncateToLength
} from "../packages/core/src/sanitize.js";

test("shared sanitize contracts stay visually distinct", () => {
  assert.equal(trimToEmpty("  hi  "), "hi");
  assert.equal(trimToEmpty(null), "");

  assert.equal(stringOrFallback("  hi  ", "x"), "hi");
  assert.equal(stringOrFallback("   ", "x"), "x");
  assert.equal(stringOrFallback(null, "x"), "x");

  assert.equal(truncateToLength("  hello world  ", 5), "hello");
  assert.equal(truncateToLength(42, 2), "42");
  assert.equal(truncateToLength(null, 8), null);
});

test("backend sanitizeString matches truncateToLength", () => {
  assert.equal(sanitizeString("  token  ", 3), "tok");
  assert.equal(sanitizeString(12, 1), "1");
  assert.equal(sanitizeString({}, 8), null);
});
