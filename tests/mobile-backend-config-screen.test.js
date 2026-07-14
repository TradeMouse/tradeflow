import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import React from "react";
import TestRenderer from "react-test-renderer";

const { act } = TestRenderer;

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const mobilePackageJson = path.join(repoRoot, "apps/mobile/package.json");
const mobileSourceRoot = path.join(repoRoot, "apps/mobile/src");
const backendConfigStorePath = path.join(mobileSourceRoot, "storage/backend-config-store.js");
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

globalThis.__DEV__ = false;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createStubComponent(name) {
  function StubComponent(props) {
    return React.createElement(name, props);
  }

  StubComponent.displayName = name;
  return StubComponent;
}

const reactNativeStub = Object.freeze({
  Alert: {
    alert() {}
  },
  BackHandler: {
    addEventListener() {
      return { remove() {} };
    }
  },
  Keyboard: {
    dismiss() {}
  },
  KeyboardAvoidingView: createStubComponent("KeyboardAvoidingView"),
  Platform: {
    OS: "ios",
    select(options) {
      return options?.ios ?? options?.default;
    }
  },
  Pressable: createStubComponent("Pressable"),
  ScrollView: createStubComponent("ScrollView"),
  StyleSheet: {
    create(value) {
      return value;
    }
  },
  Text: createStubComponent("Text"),
  TextInput: createStubComponent("TextInput"),
  View: createStubComponent("View")
});

function installMobileSourceTranspiler() {
  const originalJsExtension = Module._extensions[".js"];

  Module._extensions[".js"] = function transpileMobileSource(module, filename) {
    if (filename === backendConfigStorePath) {
      module._compile(
        "Object.defineProperty(exports, '__esModule', { value: true }); exports.DEFAULT_BACKEND_CONFIG = Object.freeze({ deploymentProfile: 'managed-default', baseUrl: 'http://localhost:4180', orgId: 'org-demo', customBaseUrl: 'http://localhost:4180', customOrgId: 'org-demo', allowCustomLocalDev: false, defaultLaborRate: null, authToken: '', sessionAuth: null });",
        filename
      );
      return;
    }

    if (filename.startsWith(mobileSourceRoot)) {
      const source = fs.readFileSync(filename, "utf8");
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

const originalModuleLoad = Module._load;
Module._load = function loadMobileStub(request, parent, isMain) {
  if (request === "react") {
    return React;
  }

  if (request === "react-native") {
    return reactNativeStub;
  }

  return originalModuleLoad.call(this, request, parent, isMain);
};

const restoreMobileSourceTranspiler = installMobileSourceTranspiler();
const { BackendConfigScreen } = mobileRequire("./src/screens/backend-config-screen.js");
restoreMobileSourceTranspiler();
Module._load = originalModuleLoad;
const { Pressable, Text } = reactNativeStub;

function getTextContent(node) {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }

  if (!node || typeof node !== "object") {
    return "";
  }

  const children = node.props?.children;
  if (Array.isArray(children)) {
    return children.map(getTextContent).join("");
  }

  return getTextContent(children);
}

function findTextNode(root, label) {
  const matches = root.findAll(
    (node) => node.type === Text && getTextContent(node) === label
  );
  assert.ok(matches.length > 0, `Expected to find text node "${label}"`);
  return matches[0];
}

function findPressableForText(root, label) {
  let node = findTextNode(root, label);

  while (node && node.type !== Pressable) {
    node = node.parent;
  }

  assert.ok(node, `Expected to find pressable ancestor for "${label}"`);
  return node;
}

test("backend config screen keeps advanced settings reachable after sign-in", async () => {
  const onSignIn = async () => ({
    ok: true,
    message: "Session sign-in succeeded. You can save and continue.",
    sessionAuth: {
      accessToken: "session-token"
    }
  });

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(BackendConfigScreen, {
          initialConfig: {
            authToken: "invite-code-123",
            baseUrl: "https://backend.test",
            orgId: "org-test",
            deploymentProfile: "managed",
            sessionAuth: null
          },
          saving: false,
          clearingWorkspace: false,
          onSave: async () => ({ ok: true }),
          onValidateConnection: async () => ({ ok: true }),
          onSignIn,
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    await act(async () => {
      await findPressableForText(renderer.root, "Join Workspace").props.onPress();
    });

    findTextNode(renderer.root, "Session status: Active");

    await act(async () => {
      findPressableForText(renderer.root, "Show advanced setup").props.onPress();
    });

    findTextNode(renderer.root, "Back to core settings");

    await act(async () => {
      findPressableForText(renderer.root, "Back to core settings").props.onPress();
    });

    findTextNode(renderer.root, "Show advanced setup");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});
