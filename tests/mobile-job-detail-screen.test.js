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
  ActivityIndicator: createStubComponent("ActivityIndicator"),
  Image: createStubComponent("Image"),
  KeyboardAvoidingView: createStubComponent("KeyboardAvoidingView"),
  Linking: {
    async openURL() {}
  },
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
  View: createStubComponent("View"),
  useWindowDimensions() {
    return {
      width: 390,
      height: 844,
      scale: 2,
      fontScale: 1
    };
  }
});

function installMobileSourceTranspiler() {
  const originalJsExtension = Module._extensions[".js"];

  Module._extensions[".js"] = function transpileMobileSource(module, filename) {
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

  if (request === "expo-audio") {
    return {
      AudioModule: {
        async requestRecordingPermissionsAsync() {
          return { granted: true };
        }
      },
      RecordingPresets: {
        HIGH_QUALITY: {}
      },
      async setAudioModeAsync() {},
      useAudioRecorder() {
        return {
          async stop() {},
          async prepareToRecordAsync() {},
          record() {},
          uri: ""
        };
      }
    };
  }

  if (request === "expo-image-picker") {
    return {
      MediaTypeOptions: {
        Images: "Images"
      },
      async launchCameraAsync() {
        return { canceled: true, assets: [] };
      },
      async launchImageLibraryAsync() {
        return { canceled: true, assets: [] };
      },
      async requestCameraPermissionsAsync() {
        return { granted: true };
      },
      async requestMediaLibraryPermissionsAsync() {
        return { granted: true };
      }
    };
  }

  return originalModuleLoad.call(this, request, parent, isMain);
};

const restoreMobileSourceTranspiler = installMobileSourceTranspiler();
const { JobDetailScreen } = mobileRequire("./src/screens/job-detail-screen.js");
restoreMobileSourceTranspiler();
Module._load = originalModuleLoad;

const { Text } = reactNativeStub;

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

const BASE_JOB = Object.freeze({
  id: "job-detail-1",
  customer: {
    name: "New Customer",
    phone: "",
    email: "",
    address: ""
  },
  tradeType: "general",
  laborRate: 95,
  status: "draft",
  scheduledFor: "",
  assignedTo: "",
  summary: "Urgency: Normal",
  recommendedFollowUp: "Confirm estimate details.",
  customerMessage: "",
  lineItems: [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 95,
      total: 95
    }
  ],
  photos: [],
  createdAt: "2026-05-20T23:20:00.000Z"
});

function createProps(job) {
  return {
    jobs: [BASE_JOB],
    job,
    approving: false,
    captureResultText: "",
    captureReviewState: null,
    captureStatusText: "",
    errorText: "",
    queueStatus: null,
    retryingOfflineQueue: false,
    mediaBaseUrl: "",
    mediaHeaders: null,
    onBack: () => {},
    onRefresh: async () => {},
    onApprove: async () => {},
    onClearJobConflicts: async () => 0,
    onRetryOfflineQueue: async () => {},
    onSaveJob: async () => {},
    onOpenConfig: () => {},
    onProcessVoiceCapture: async () => {},
    onAddPhoto: async () => {},
    processingCapture: false,
    captureStatusText: "",
    captureResultText: "",
    savingJob: false,
    workflowState: null,
    onClearCaptureReview: () => {}
  };
}

test("job detail screen renders safely when the selected job is missing", async () => {
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(null))
      );
    });

    findTextNode(renderer.root, "Jump to a section");
    findTextNode(renderer.root, "Voice & Photo Capture");
    findTextNode(renderer.root, "Customer & Job Details");
    findTextNode(renderer.root, "No delivery record yet");
    findTextNode(renderer.root, "No consent record yet");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});
