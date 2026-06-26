import { sanitizeString } from "../utils/sanitize.js";

export const PRODUCT_ONBOARDING_STORAGE_KEY = "tradeflow_mobile_product_onboarding_v1";
export const PRODUCT_ONBOARDING_VERSION = 1;

export {
  completeProductOnboarding,
  createDefaultProductOnboardingState,
  loadProductOnboardingState,
  normalizeProductOnboardingState
};

function createDefaultProductOnboardingState() {
  return {
    completed: false,
    completedAt: "",
    skipped: false,
    version: PRODUCT_ONBOARDING_VERSION
  };
}

async function loadProductOnboardingState(storage, { storageKey = PRODUCT_ONBOARDING_STORAGE_KEY } = {}) {
  const adapter = assertStorageAdapter(storage);

  try {
    const raw = await adapter.getItem(storageKey);
    if (!raw) {
      return createDefaultProductOnboardingState();
    }

    return normalizeProductOnboardingState(JSON.parse(raw));
  } catch {
    return createDefaultProductOnboardingState();
  }
}

async function completeProductOnboarding(storage, {
  skipped = false,
  storageKey = PRODUCT_ONBOARDING_STORAGE_KEY,
  now = () => new Date()
} = {}) {
  const adapter = assertStorageAdapter(storage);
  const completedAt = normalizeTimestamp(now());
  const state = normalizeProductOnboardingState({
    completed: true,
    completedAt,
    skipped,
    version: PRODUCT_ONBOARDING_VERSION
  });

  await adapter.setItem(storageKey, JSON.stringify(state));
  return state;
}

function normalizeProductOnboardingState(value) {
  if (!value || typeof value !== "object") {
    return createDefaultProductOnboardingState();
  }

  const completed = Boolean(value.completed);
  const completedAt = completed ? sanitizeString(value.completedAt, "") : "";
  return {
    completed,
    completedAt,
    skipped: completed ? Boolean(value.skipped) : false,
    version: PRODUCT_ONBOARDING_VERSION
  };
}

function normalizeTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return new Date().toISOString();
  }

  return date.toISOString();
}

function assertStorageAdapter(storage) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    throw new Error("Product onboarding storage adapter requires getItem and setItem functions.");
  }

  return storage;
}
