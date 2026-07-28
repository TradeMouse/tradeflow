import assert from "node:assert/strict";
import test from "node:test";

import { clone, safeJson } from "../packages/core/src/json.js";

function installGlobal(name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value
  });

  return () => {
    if (!previous) {
      delete globalThis[name];
      return;
    }

    Object.defineProperty(globalThis, name, previous);
  };
}

test("clone uses structuredClone when available", () => {
  const source = {
    nested: {
      count: 2
    },
    labels: ["alpha", "beta"]
  };

  const copy = clone(source);

  assert.deepEqual(copy, source);
  assert.notStrictEqual(copy, source);
  assert.notStrictEqual(copy.nested, source.nested);
});

test("clone falls back to JSON serialization when structuredClone is unavailable", () => {
  const restoreStructuredClone = installGlobal("structuredClone", undefined);

  try {
    const source = {
      nested: {
        enabled: true
      },
      labels: ["alpha", "beta"]
    };

    const copy = clone(source);

    assert.deepEqual(copy, source);
    assert.notStrictEqual(copy, source);
    assert.notStrictEqual(copy.nested, source.nested);
  } finally {
    restoreStructuredClone();
  }
});

test("safeJson returns the parsed body when response.json succeeds", async () => {
  const payload = {
    ok: true,
    count: 3
  };

  const result = await safeJson({
    async json() {
      return payload;
    }
  });

  assert.deepEqual(result, payload);
});

test("safeJson returns null when response.json throws", async () => {
  const result = await safeJson({
    async json() {
      throw new Error("malformed json");
    }
  });

  assert.equal(result, null);
});
