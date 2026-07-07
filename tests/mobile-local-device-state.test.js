import test from "node:test";
import assert from "node:assert/strict";
import { createOfflineOperationQueue } from "../apps/mobile/src/sync/offline-operation-queue.js";
import {
  buildLocalDeviceContextFingerprint,
  clearBackendCredentials,
  shouldResetLocalJobState
} from "../apps/mobile/src/storage/local-device-state.js";

function createMemoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, String(value));
    }
  };
}

function createJob(id) {
  return {
    id,
    customer: {
      name: "Alex Customer",
      phone: "+15550001111",
      address: "42 Service Lane",
      email: "alex@example.com"
    },
    status: "ready_for_review",
    tradeType: "plumbing",
    laborRate: 125,
    summary: "Summary",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "Estimate ready.",
    rawTranscript: "",
    photos: [],
    createdAt: "2026-05-24T00:00:00.000Z"
  };
}

function createBaseConfig(overrides = {}) {
  return {
    deploymentProfile: "managed-default",
    baseUrl: "https://backend.example",
    orgId: "org-a",
    customBaseUrl: "https://backend.example",
    customOrgId: "org-a",
    allowCustomLocalDev: false,
    authToken: "bootstrap-code",
    sessionAuth: null,
    ...overrides
  };
}

function buildQueueContextFingerprint(config) {
  const sessionAuth = config?.sessionAuth && typeof config.sessionAuth === "object"
    ? config.sessionAuth
    : null;

  return JSON.stringify({
    baseUrl: config?.baseUrl || "",
    orgId: config?.orgId || "",
    sessionAccessToken: sessionAuth?.accessToken || "",
    sessionSubject: sessionAuth?.subject || "",
    fallbackAuthToken: sessionAuth ? "" : (config?.authToken || "")
  });
}

test("local device sign-in keeps the same context fingerprint and does not reset local state", () => {
  const previousConfig = createBaseConfig();
  const nextConfig = {
    ...previousConfig,
    authToken: "",
    sessionAuth: {
      accessToken: "session-access-token",
      refreshToken: "session-refresh-token",
      subject: "user-a"
    }
  };

  assert.equal(buildLocalDeviceContextFingerprint(previousConfig), buildLocalDeviceContextFingerprint(nextConfig));
  assert.equal(shouldResetLocalJobState(previousConfig, nextConfig), false);
});

test("sign-out clears backend credentials and still invalidates the offline queue context", async () => {
  const signedInConfig = createBaseConfig({
    authToken: "",
    sessionAuth: {
      accessToken: "session-access-token",
      refreshToken: "session-refresh-token",
      subject: "user-a"
    }
  });
  const signedOutConfig = clearBackendCredentials(signedInConfig);

  assert.equal(signedOutConfig.authToken, "");
  assert.equal(signedOutConfig.sessionAuth, null);
  assert.equal(shouldResetLocalJobState(signedInConfig, signedOutConfig), true);

  const storage = createMemoryStorage();
  const queue = createOfflineOperationQueue({
    storage,
    storageKey: "local-device-state-sign-out",
    now: () => Date.parse("2026-05-24T00:10:00.000Z"),
    baseBackoffMs: 1000,
    maxBackoffMs: 8000
  });

  const initialSync = await queue.syncContext(buildQueueContextFingerprint(signedInConfig));
  assert.equal(initialSync.contextChanged, true);

  await queue.enqueueSave(
    createJob("job-sign-out"),
    { error: Object.assign(new Error("Service unavailable"), { status: 503 }) }
  );

  const cleared = await queue.syncContext(buildQueueContextFingerprint(signedOutConfig));
  assert.equal(cleared.contextChanged, true);
  assert.equal(cleared.removedCount, 1);
  assert.equal(cleared.totalCount, 0);
  assert.equal(cleared.pendingCount, 0);
  assert.equal(cleared.conflictCount, 0);
});

test("org/context switch changes the local device fingerprint and requests local state reset", () => {
  const previousConfig = createBaseConfig();
  const nextConfig = createBaseConfig({
    orgId: "org-b",
    customOrgId: "org-b"
  });

  assert.notEqual(buildLocalDeviceContextFingerprint(previousConfig), buildLocalDeviceContextFingerprint(nextConfig));
  assert.equal(shouldResetLocalJobState(previousConfig, nextConfig), true);
});
