import test from "node:test";
import assert from "node:assert/strict";
import {
  PRODUCT_ONBOARDING_STORAGE_KEY,
  PRODUCT_ONBOARDING_VERSION,
  completeProductOnboarding,
  createDefaultProductOnboardingState,
  loadProductOnboardingState,
  normalizeProductOnboardingState
} from "../apps/mobile/src/storage/product-onboarding-store.js";

function createMemoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    async getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    async setItem(key, value) {
      data.set(key, value);
    }
  };
}

test("product onboarding defaults to incomplete state", async () => {
  const storage = createMemoryStorage();
  const state = await loadProductOnboardingState(storage);

  assert.deepEqual(state, createDefaultProductOnboardingState());
});

test("product onboarding load recovers from corrupted storage", async () => {
  const storage = createMemoryStorage({
    [PRODUCT_ONBOARDING_STORAGE_KEY]: "{not-json"
  });
  const state = await loadProductOnboardingState(storage);

  assert.equal(state.completed, false);
  assert.equal(state.skipped, false);
});

test("completeProductOnboarding persists completion metadata", async () => {
  const storage = createMemoryStorage();
  const now = () => new Date("2026-06-26T20:00:00.000Z");
  const state = await completeProductOnboarding(storage, { now });

  assert.equal(state.completed, true);
  assert.equal(state.completedAt, "2026-06-26T20:00:00.000Z");
  assert.equal(state.skipped, false);
  assert.equal(state.version, PRODUCT_ONBOARDING_VERSION);

  const reloaded = await loadProductOnboardingState(storage);
  assert.deepEqual(reloaded, state);
});

test("completeProductOnboarding records skipped completion", async () => {
  const storage = createMemoryStorage();
  const state = await completeProductOnboarding(storage, {
    skipped: true,
    now: () => new Date("2026-06-26T20:05:00.000Z")
  });

  assert.equal(state.completed, true);
  assert.equal(state.skipped, true);
  assert.equal(state.completedAt, "2026-06-26T20:05:00.000Z");
});

test("completeProductOnboarding uses the default clock when none is provided", async () => {
  const storage = createMemoryStorage();
  const before = Date.now();
  const state = await completeProductOnboarding(storage);
  const after = Date.now();

  assert.equal(state.completed, true);
  assert.equal(state.skipped, false);
  assert.equal(state.version, PRODUCT_ONBOARDING_VERSION);
  assert.equal(Number.isNaN(Date.parse(state.completedAt)), false);
  assert.equal(new Date(state.completedAt).toISOString(), state.completedAt);
  assert.equal(Date.parse(state.completedAt) >= before - 1000, true);
  assert.equal(Date.parse(state.completedAt) <= after + 1000, true);
});

test("normalizeProductOnboardingState ignores stale incomplete metadata", () => {
  const state = normalizeProductOnboardingState({
    completed: false,
    completedAt: "2026-06-26T20:10:00.000Z",
    skipped: true,
    version: 99
  });

  assert.deepEqual(state, createDefaultProductOnboardingState());
});

test("product onboarding rejects invalid adapters and normalizes invalid timestamps", async () => {
  await assert.rejects(loadProductOnboardingState({}), /requires getItem and setItem/);

  const storage = createMemoryStorage();
  const state = await completeProductOnboarding(storage, {
    now: () => "not-a-date"
  });

  assert.equal(state.completed, true);
  assert.equal(state.skipped, false);
  assert.equal(Number.isNaN(Date.parse(state.completedAt)), false);
});
