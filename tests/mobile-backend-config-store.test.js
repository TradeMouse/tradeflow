import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  installMobileSourceTranspiler,
  installModuleLoadStubs,
  mobileRequire,
  mobileSourceRoot
} from "./helpers/mobile-source-loader.js";

const backendConfigStorePath = path.join(mobileSourceRoot, "storage/backend-config-store.js");
const backendConfigPolicyPath = path.join(mobileSourceRoot, "storage/backend-config-policy.js");

globalThis.__DEV__ = false;

const asyncStorageState = {
  value: null,
  getCalls: [],
  setCalls: []
};

const reactNativeStub = {
  Platform: {
    OS: "ios"
  }
};

function loadBackendConfigStore({
  platformOS = "ios",
  storedValue = null,
  managedBaseUrlEnv = ""
} = {}) {
  const previousManagedBaseUrlEnv = process.env.EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL;
  const restoreMobileSourceTranspiler = installMobileSourceTranspiler();
  asyncStorageState.value = storedValue;
  asyncStorageState.getCalls = [];
  asyncStorageState.setCalls = [];
  reactNativeStub.Platform.OS = platformOS;
  process.env.EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL = managedBaseUrlEnv;
  delete mobileRequire.cache[backendConfigStorePath];
  delete mobileRequire.cache[backendConfigPolicyPath];

  const restoreModuleLoadStubs = installModuleLoadStubs({
    "react-native": reactNativeStub,
    "@react-native-async-storage/async-storage": {
      async getItem(key) {
        asyncStorageState.getCalls.push(key);
        return asyncStorageState.value;
      },
      async setItem(key, value) {
        asyncStorageState.setCalls.push([key, value]);
        asyncStorageState.value = value;
      }
    }
  });

  try {
    const module = mobileRequire("./src/storage/backend-config-store.js");
    const {
      buildLocalDeviceContextFingerprint,
      clearBackendCredentials,
      shouldResetLocalJobState
    } = mobileRequire("./src/storage/local-device-state.js");
    const {
      normalizeSessionAuth,
      resolveSessionToken,
      sessionAuthEquals
    } = mobileRequire("./src/utils/session-auth.js");

    return {
      module,
      buildLocalDeviceContextFingerprint,
      clearBackendCredentials,
      shouldResetLocalJobState,
      normalizeSessionAuth,
      resolveSessionToken,
      sessionAuthEquals,
      restore() {
        if (previousManagedBaseUrlEnv === undefined) {
          delete process.env.EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL;
        } else {
          process.env.EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL = previousManagedBaseUrlEnv;
        }
      }
    };
  } finally {
    restoreMobileSourceTranspiler();
    restoreModuleLoadStubs();
  }
}

test("loadBackendConfig returns defaults when storage is empty", async () => {
  const { module, restore } = loadBackendConfigStore();
  try {
    const config = await module.loadBackendConfig();

    assert.equal(asyncStorageState.getCalls.length, 1);
    assert.equal(config.deploymentProfile, module.DEFAULT_BACKEND_CONFIG.deploymentProfile);
    assert.equal(config.baseUrl, "http://localhost:4180");
    assert.equal(config.customBaseUrl, "http://localhost:4180");
    assert.equal(config.customOrgId, "org-demo");
    assert.equal(config.authToken, "");
    assert.equal(config.sessionAuth, null);
    assert.equal(config.defaultLaborRate, null);
  } finally {
    restore();
  }
});

test("saveBackendConfig normalizes and persists payloads", async () => {
  const { module, restore } = loadBackendConfigStore();
  try {
    const saved = await module.saveBackendConfig({
      deploymentProfile: "enterprise_custom",
      customBaseUrl: "https://ops.tradeflow.example/",
      customOrgId: " org-123 ",
      allowCustomLocalDev: true,
      defaultLaborRate: "142.5",
      authToken: " invite-code-123 ",
      sessionAuth: {
        accessToken: " session-token "
      }
    });

    assert.equal(asyncStorageState.setCalls.length, 1);
    assert.equal(asyncStorageState.setCalls[0][0], "tradeflow_mobile_backend_config_v1");
    assert.deepEqual(JSON.parse(asyncStorageState.setCalls[0][1]), saved);
    assert.equal(saved.deploymentProfile, "enterprise-custom");
    assert.equal(saved.baseUrl, "https://ops.tradeflow.example");
    assert.equal(saved.customBaseUrl, "https://ops.tradeflow.example");
    assert.equal(saved.customOrgId, "org-123");
    assert.equal(saved.allowCustomLocalDev, true);
    assert.equal(saved.defaultLaborRate, 142.5);
    assert.equal(saved.authToken, "invite-code-123");
    assert.equal(saved.sessionAuth.accessToken, "session-token");
    assert.equal(module.resolveAuthToken(saved), "session-token");
  } finally {
    restore();
  }
});

test("loadBackendConfig rewrites loopback URLs on Android and falls back from invalid JSON", async () => {
  const { module: androidModule, restore: restoreAndroid } = loadBackendConfigStore({
    platformOS: "android",
    storedValue: JSON.stringify({
      deploymentProfile: "enterprise_custom",
      customBaseUrl: "http://localhost:4180/",
      customOrgId: "org-android"
    })
  });

  try {
    const config = await androidModule.loadBackendConfig();
    assert.equal(config.baseUrl, "http://10.0.2.2:4180");
    assert.equal(config.customBaseUrl, "http://10.0.2.2:4180");
    assert.equal(config.customOrgId, "org-android");
  } finally {
    restoreAndroid();
  }

  const { module: fallbackModule, restore: restoreFallback } = loadBackendConfigStore({
    platformOS: "ios",
    storedValue: "{not-json"
  });

  try {
    const config = await fallbackModule.loadBackendConfig();
    assert.equal(config.baseUrl, fallbackModule.DEFAULT_BACKEND_CONFIG.baseUrl);
    assert.equal(config.customBaseUrl, fallbackModule.DEFAULT_BACKEND_CONFIG.customBaseUrl);
    assert.equal(config.authToken, "");
  } finally {
    restoreFallback();
  }
});

test("backend config store exercises local device and session auth helpers", () => {
  const {
    buildLocalDeviceContextFingerprint,
    clearBackendCredentials,
    normalizeSessionAuth,
    resolveSessionToken,
    sessionAuthEquals,
    shouldResetLocalJobState,
    restore
  } = loadBackendConfigStore();

  try {
    const signedInConfig = {
      baseUrl: "https://backend.example",
      orgId: "org-a",
      deploymentProfile: "managed-default",
      customBaseUrl: "https://backend.example",
      customOrgId: "org-a",
      allowCustomLocalDev: false,
      authToken: "",
      sessionAuth: {
        accessToken: " session-token ",
        refreshToken: " refresh-token ",
        subject: " user-a "
      }
    };

    const signedOutConfig = clearBackendCredentials(signedInConfig);

    assert.equal(signedOutConfig.authToken, "");
    assert.equal(signedOutConfig.sessionAuth, null);
    assert.equal(shouldResetLocalJobState(signedInConfig, signedOutConfig), true);
    assert.equal(
      buildLocalDeviceContextFingerprint(signedInConfig),
      buildLocalDeviceContextFingerprint({
        ...signedInConfig,
        authToken: "invite-code-123",
        sessionAuth: null
      })
    );
    assert.deepEqual(
      normalizeSessionAuth({
        accessToken: " token ",
        refreshToken: " refresh ",
        expiresAt: " 2026-07-03T12:00:00.000Z "
      }),
      {
        accessToken: "token",
        refreshToken: "refresh",
        expiresAt: "2026-07-03T12:00:00.000Z"
      }
    );
    assert.equal(resolveSessionToken(signedInConfig.sessionAuth), "session-token");
    assert.equal(
      sessionAuthEquals(
        signedInConfig.sessionAuth,
        {
          accessToken: "session-token",
          refreshToken: "refresh-token",
          subject: "user-a"
        }
      ),
      true
    );
    assert.equal(
      sessionAuthEquals(
        signedInConfig.sessionAuth,
        {
          accessToken: "session-token",
          refreshToken: "refresh-token",
          subject: "user-b"
        }
      ),
      false
    );
  } finally {
    restore();
  }
});
