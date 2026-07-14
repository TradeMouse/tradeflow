import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const mobilePackageJson = path.join(repoRoot, "apps/mobile/package.json");
const mobileSourceRoot = path.join(repoRoot, "apps/mobile/src");
const crashReportingPath = path.join(mobileSourceRoot, "telemetry/crash-reporting.js");
const mobileRequire = createRequire(mobilePackageJson);
const { Module } = mobileRequire("module");
const { transformSync } = mobileRequire("@babel/core");
const babelPresetExpoModule = mobileRequire("babel-preset-expo");
const babelPresetExpo = typeof babelPresetExpoModule === "function"
  ? babelPresetExpoModule
  : babelPresetExpoModule.default;
const transformModulesCommonjsModule = mobileRequire("@babel/plugin-transform-modules-commonjs");
const transformModulesCommonjs = typeof transformModulesCommonjsModule === "function"
  ? transformModulesCommonjsModule
  : transformModulesCommonjsModule.default;

const sentryStubState = {
  initOptions: null,
  breadcrumbs: [],
  capturedExceptions: [],
  globalTags: [],
  globalContexts: [],
  withScopeCalls: 0
};

let sentryStub = null;
let constantsStub = null;

function createSentryStub() {
  return {
    default: null,
    init(options) {
      sentryStubState.initOptions = options;
    },
    withScope(callback) {
      sentryStubState.withScopeCalls += 1;
      const scope = {
        setLevel(level) {
          sentryStubState.scopeLevel = level;
        },
        setTag(key, value) {
          sentryStubState.scopeTags = sentryStubState.scopeTags || {};
          sentryStubState.scopeTags[key] = value;
        },
        setContext(key, value) {
          sentryStubState.scopeContexts = sentryStubState.scopeContexts || {};
          sentryStubState.scopeContexts[key] = value;
        }
      };
      callback(scope);
    },
    addBreadcrumb(breadcrumb) {
      sentryStubState.breadcrumbs.push(breadcrumb);
    },
    captureException(error) {
      sentryStubState.capturedExceptions.push(error);
    },
    setTag(key, value) {
      sentryStubState.globalTags.push([key, value]);
    },
    setContext(key, value) {
      sentryStubState.globalContexts.push([key, value]);
    }
  };
}

function createConstantsStub() {
  return {
    default: null,
    expoConfig: {
      version: "0.2.30",
      android: {
        versionCode: 32
      },
      ios: {
        buildNumber: "44"
      },
      runtimeVersion: "2026.07.13"
    },
    executionEnvironment: "standalone"
  };
}

function installMobileSourceTranspiler() {
  const originalJsExtension = Module._extensions[".js"];

  Module._extensions[".js"] = function transpileMobileSource(module, filename) {
    if (filename.startsWith(mobileSourceRoot)) {
      let source = fs.readFileSync(filename, "utf8");
      if (filename === crashReportingPath) {
        source = source.replace(
          /import\((['"][^'"]+['"])\)/g,
          "Promise.resolve().then(() => require($1))"
        );
      }

      const result = transformSync(source, {
        filename,
        babelrc: false,
        configFile: false,
        presets: [babelPresetExpo],
        plugins: [transformModulesCommonjs]
      });

      module._compile(result?.code || source, filename);
      return;
    }

    return originalJsExtension(module, filename);
  };

  return () => {
    Module._extensions[".js"] = originalJsExtension;
  };
}

function loadCrashReportingModule({
  dsn = "https://public@example.invalid/1",
  supportedRuntime = true,
  environment = "production"
} = {}) {
  const previousDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  const previousEnv = process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
  const previousNodeEnv = process.env.NODE_ENV;
  const previousDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");

  process.env.EXPO_PUBLIC_SENTRY_DSN = dsn;
  process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = environment;
  process.env.NODE_ENV = "production";
  if (supportedRuntime) {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {}
    });
  } else {
    delete globalThis.document;
  }

  sentryStubState.initOptions = null;
  sentryStubState.breadcrumbs = [];
  sentryStubState.capturedExceptions = [];
  sentryStubState.globalTags = [];
  sentryStubState.globalContexts = [];
  sentryStubState.withScopeCalls = 0;
  sentryStubState.scopeLevel = null;
  sentryStubState.scopeTags = {};
  sentryStubState.scopeContexts = {};
  sentryStub = createSentryStub();
  sentryStub.default = sentryStub;
  constantsStub = createConstantsStub();
  constantsStub.default = constantsStub;

  const originalModuleLoad = Module._load;
  const restoreMobileSourceTranspiler = installMobileSourceTranspiler();
  let hooksRestored = false;
  const restoreModuleHooks = () => {
    if (hooksRestored) {
      return;
    }

    restoreMobileSourceTranspiler();
    Module._load = originalModuleLoad;
    hooksRestored = true;
  };

  Module._load = function loadCrashReportingStub(request, parent, isMain) {
    if (request === "@sentry/react-native") {
      return sentryStub;
    }

    if (request === "expo-constants") {
      return constantsStub;
    }

    return originalModuleLoad.call(this, request, parent, isMain);
  };

  try {
    delete mobileRequire.cache[crashReportingPath];
    const module = mobileRequire("./src/telemetry/crash-reporting.js");

    return {
      module,
      restore() {
        restoreModuleHooks();

        if (previousDsn === undefined) {
          delete process.env.EXPO_PUBLIC_SENTRY_DSN;
        } else {
          process.env.EXPO_PUBLIC_SENTRY_DSN = previousDsn;
        }

        if (previousEnv === undefined) {
          delete process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
        } else {
          process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = previousEnv;
        }

        if (previousNodeEnv === undefined) {
          delete process.env.NODE_ENV;
        } else {
          process.env.NODE_ENV = previousNodeEnv;
        }

        if (!previousDocumentDescriptor) {
          delete globalThis.document;
        } else {
          Object.defineProperty(globalThis, "document", previousDocumentDescriptor);
        }
      }
    };
  } catch (error) {
    restoreModuleHooks();
    throw error;
  }
}

test("initializeCrashReporting configures sentry and redacts events", async () => {
  const { module, restore } = loadCrashReportingModule();
  try {
    const initialized = await module.initializeCrashReporting();
    assert.equal(initialized, true);
    assert.equal(sentryStubState.initOptions.dsn, "https://public@example.invalid/1");
    assert.equal(sentryStubState.initOptions.release, "tradeflow-mobile@0.2.30+32");
    assert.equal(sentryStubState.initOptions.environment, "production");
    assert.equal(sentryStubState.initOptions.dist, "32");
    assert.equal(sentryStubState.globalTags.some(([key, value]) => key === "tradeflow.app_version" && value === "0.2.30"), true);
    assert.equal(sentryStubState.globalTags.some(([key, value]) => key === "tradeflow.app_build" && value === "32"), true);

    const sanitizedEvent = sentryStubState.initOptions.beforeSend({
      user: { id: "user-1" },
      request: { url: "https://example.invalid/private" },
      message: "Bearer secret-token https://example.invalid/private payload payload payload payload payload payload payload payload payload payload payload payload",
      breadcrumbs: [
        {
          category: "tradeflow.handled_error",
          message: "Handled error in setup Bearer secret-token https://example.invalid/private",
          data: {
            context: " setup ",
            name: " Network error ",
            status: "500",
            hasApprovedJob: true
          }
        },
        {
          category: "tradeflow.api",
          message: "POST /api/send Bearer secret-token https://example.invalid/private",
          data: {
            routePattern: " api/send ",
            method: "post",
            status: "201",
            outcome: "blocked",
            requestId: " req-123 ",
            clientRequestId: " client-456 "
          }
        },
        {
          category: "other",
          message: "ignored"
        }
      ],
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Sensitive value"
          }
        ]
      }
    });

    assert.equal(sanitizedEvent.user, undefined);
    assert.equal(sanitizedEvent.request, undefined);
    assert.equal(sanitizedEvent.message, "Tradeflow crash: TypeError");
    assert.equal(sanitizedEvent.breadcrumbs.length, 2);
    assert.equal(sanitizedEvent.breadcrumbs[0].category, "tradeflow.handled_error");
    assert.equal(sanitizedEvent.breadcrumbs[0].data.context, "setup");
    assert.equal(sanitizedEvent.breadcrumbs[0].data.name, "Network_error");
    assert.equal(sanitizedEvent.breadcrumbs[0].data.status, "500");
    assert.equal(sanitizedEvent.breadcrumbs[1].category, "tradeflow.api");
    assert.equal(sanitizedEvent.breadcrumbs[1].data.routePattern, "/api/send");
    assert.equal(sanitizedEvent.breadcrumbs[1].data.method, "post");
    assert.equal(sanitizedEvent.breadcrumbs[1].data.outcome, "blocked");
    assert.equal(sanitizedEvent.exception.values[0].value, "TypeError [redacted]");

    const redactedMessageEvent = sentryStubState.initOptions.beforeSend({
      message: "Bearer secret-token https://example.invalid/private payload payload payload payload payload payload payload payload payload payload payload"
    });
    assert.equal(redactedMessageEvent.message.includes("Bearer [redacted]"), true);
    assert.equal(redactedMessageEvent.message.includes("[redacted-url]"), true);
    assert.equal(redactedMessageEvent.message.length <= 120, true);

    assert.equal(
      sentryStubState.initOptions.beforeBreadcrumb({
        category: "unknown",
        message: "ignored"
      }),
      null
    );
  } finally {
    restore();
  }
});

test("captureHandledError and recordApiBreadcrumb use sanitized sentry scopes", async () => {
  const { module, restore } = loadCrashReportingModule({
    environment: "internal"
  });
  try {
    const initialized = await module.initializeCrashReporting();
    assert.equal(initialized, true);

    const handled = await module.captureHandledError(
      null,
      "job detail",
      {
        name: "voice capture",
        status: "503",
        hasApprovedJob: true
      }
    );
    assert.equal(handled, true);
    assert.equal(sentryStubState.withScopeCalls, 1);
    assert.equal(sentryStubState.capturedExceptions.length, 1);
    assert.equal(sentryStubState.scopeTags["tradeflow.error_context"], "job_detail");
    assert.equal(sentryStubState.scopeTags["tradeflow.error_name"], "voice_capture");
    assert.equal(sentryStubState.scopeTags["tradeflow.error_status"], "503");
    assert.equal(sentryStubState.scopeTags["tradeflow.has_approved_job"], "true");
    assert.equal(sentryStubState.breadcrumbs.some((item) => item.category === "tradeflow.handled_error"), true);

    const breadcrumb = await module.recordApiBreadcrumb({
      routePattern: " /api/send ",
      method: "post",
      status: "429",
      outcome: "network_error",
      requestId: " req-1 ",
      clientRequestId: " client-2 "
    });
    assert.equal(breadcrumb, true);
    assert.equal(sentryStubState.breadcrumbs.some((item) => item.category === "tradeflow.api"), true);

    const apiBreadcrumb = sentryStubState.breadcrumbs.find((item) => item.category === "tradeflow.api");
    assert.equal(apiBreadcrumb.message, "post /api/send");
    assert.equal(apiBreadcrumb.data.outcome, "network_error");
    assert.equal(apiBreadcrumb.data.status, "429");
    assert.equal(apiBreadcrumb.data.requestId, "req-1");
    assert.equal(apiBreadcrumb.data.clientRequestId, "client-2");
  } finally {
    restore();
  }
});

test("crash reporting returns false when sentry init is unavailable", async () => {
  const { module, restore } = loadCrashReportingModule();
  try {
    sentryStub.default = {};
    sentryStub.init = undefined;

    assert.equal(await module.initializeCrashReporting(), false);
    assert.equal(sentryStubState.initOptions, null);
    assert.equal(sentryStubState.globalTags.length, 0);
  } finally {
    restore();
  }
});

test("crash reporting covers fallback metadata and breadcrumb sanitization branches", async () => {
  const { module, restore } = loadCrashReportingModule({
    environment: ""
  });
  try {
    sentryStub.default = "not-object";
    constantsStub.default = "not-object";
    delete sentryStub.setContext;
    constantsStub.expoConfig = {
      version: "1.2.3",
      runtimeVersion: ""
    };

    const initialized = await module.initializeCrashReporting();
    assert.equal(initialized, true);
    assert.equal(sentryStubState.initOptions.release, "tradeflow-mobile@1.2.3");
    assert.equal(sentryStubState.initOptions.dist, undefined);
    assert.equal(sentryStubState.globalContexts.length, 0);
    assert.equal(sentryStubState.initOptions.beforeSend(null), null);

    const emptyRedactedEvent = sentryStubState.initOptions.beforeSend({
      breadcrumbs: [],
      message: "   "
    });
    assert.equal(emptyRedactedEvent.breadcrumbs, undefined);
    assert.equal(emptyRedactedEvent.message, "");

    const handledBreadcrumb = sentryStubState.initOptions.beforeBreadcrumb({
      category: "tradeflow.handled_error",
      message: "Bearer secret-token https://example.invalid/private",
      data: []
    });
    assert.equal(handledBreadcrumb.category, "tradeflow.handled_error");
    assert.equal(handledBreadcrumb.data.context, "default");
    assert.equal(handledBreadcrumb.data.name, "Error");
    assert.equal(handledBreadcrumb.data.status, "unknown");
    assert.equal(handledBreadcrumb.data.hasApprovedJob, false);
    assert.equal(handledBreadcrumb.message.includes("Bearer [redacted]"), true);
      assert.equal(handledBreadcrumb.message.includes("[redacted-url]"), true);

    const apiBreadcrumb = sentryStubState.initOptions.beforeBreadcrumb({
      category: "tradeflow.api",
      message: "Bearer secret-token https://example.invalid/private",
      data: {
        label: "api/send",
        method: 123,
        outcome: "blocked",
        requestId: " req-1 ",
        clientRequestId: null
      }
    });
    assert.equal(apiBreadcrumb.category, "tradeflow.api");
    assert.equal(apiBreadcrumb.data.routePattern, "/api/send");
    assert.equal(apiBreadcrumb.data.method, "123");
    assert.equal(apiBreadcrumb.data.status, "unknown");
    assert.equal(apiBreadcrumb.data.outcome, "blocked");
    assert.equal(apiBreadcrumb.data.requestId, "req-1");
    assert.equal(apiBreadcrumb.data.clientRequestId, "");
    assert.equal(apiBreadcrumb.message.includes("Bearer [redacted]"), true);

    const apiDefault = await module.recordApiBreadcrumb({
      label: "api/send"
    });
    assert.equal(apiDefault, true);
    const latestApiBreadcrumb = [...sentryStubState.breadcrumbs].reverse().find((item) => item.category === "tradeflow.api");
    assert.equal(latestApiBreadcrumb.level, "info");
    assert.equal(latestApiBreadcrumb.data.outcome, "ok");
    assert.equal(latestApiBreadcrumb.data.routePattern, "/api/send");

    const handled = await module.captureHandledError(
      new Error("boom"),
      "job detail",
      { status: 12 }
    );
    assert.equal(handled, true);
    assert.equal(sentryStubState.capturedExceptions.at(-1).message, "boom");
    assert.equal(sentryStubState.scopeTags["tradeflow.error_status"], "12");

    sentryStub.addBreadcrumb = undefined;
    assert.equal(await module.recordApiBreadcrumb({}), false);
  } finally {
    restore();
  }
});

test("crash reporting returns false when unavailable", async () => {
  const { module, restore } = loadCrashReportingModule({
    dsn: "",
    supportedRuntime: false,
    environment: "development"
  });
  try {
    assert.equal(await module.initializeCrashReporting(), false);
    assert.equal(await module.captureHandledError(new Error("boom"), "default"), false);
    assert.equal(await module.recordApiBreadcrumb({ routePattern: "/test" }), false);
    assert.equal(sentryStubState.initOptions, null);
    assert.equal(sentryStubState.capturedExceptions.length, 0);
    assert.equal(sentryStubState.breadcrumbs.length, 0);
  } finally {
    restore();
  }
});
