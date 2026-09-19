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

const hardwareBackHandlers = [];

function createStubComponent(name) {
  function StubComponent(props) {
    return React.createElement(name, props);
  }

  StubComponent.displayName = name;
  return StubComponent;
}

const reactNativeStub = {
  Alert: {
    alert() {}
  },
  BackHandler: {
    addEventListener(eventName, handler) {
      if (eventName === "hardwareBackPress" && typeof handler === "function") {
        hardwareBackHandlers.push(handler);
      }
      return {
        remove() {
          const index = hardwareBackHandlers.indexOf(handler);
          if (index >= 0) {
            hardwareBackHandlers.splice(index, 1);
          }
        }
      };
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
};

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
const {
  BackendConfigDeploymentSection,
  BackendConfigHeroCard,
  BackendConfigPricingSection,
  BackendConfigSessionSection
} = mobileRequire("./src/screens/backend-config-components.js");
restoreMobileSourceTranspiler();
Module._load = originalModuleLoad;
const { Pressable, Text, TextInput } = reactNativeStub;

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

function findTextInputForPlaceholder(root, placeholder) {
  const matches = root.findAll(
    (node) => node.type === TextInput && node.props?.placeholder === placeholder
  );
  assert.ok(matches.length > 0, `Expected to find text input with placeholder "${placeholder}"`);
  return matches[0];
}

function exercisePressableStyles(root) {
  for (const node of root.findAll(
    (candidate) => candidate.type === Pressable && typeof candidate.props?.style === "function"
  )) {
    node.props.style({ pressed: false });
    node.props.style({ pressed: true });
  }
}

function fireHardwareBackPress() {
  let handled = false;
  for (const handler of [...hardwareBackHandlers].reverse()) {
    handled = handler?.() === true || handled;
    if (handled) {
      return true;
    }
  }
  return handled;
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
      findTextInputForPlaceholder(renderer.root, "Paste invite link or access code").props.onChangeText("invite-code-456");
    });

    findTextNode(renderer.root, "Session status: Not signed in");

    await act(async () => {
      await findPressableForText(renderer.root, "Join Workspace").props.onPress();
    });

    findTextNode(renderer.root, "Session status: Active");

    await act(async () => {
      findTextInputForPlaceholder(renderer.root, "e.g. 125").props.onChangeText("142.5");
    });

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

test("backend config screen lets a managed user save and continue right after sign-in from the main screen", async () => {
  const savedConfigs = [];
  const onSignIn = async () => ({
    ok: true,
    message: "Session sign-in succeeded. You can save and continue.",
    sessionAuth: {
      accessToken: "session-token"
    }
  });
  const onSave = async (config) => {
    savedConfigs.push(config);
    return { ok: true };
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(BackendConfigScreen, {
          initialConfig: {
            authToken: "invite-code-123",
            baseUrl: "https://backend.test",
            orgId: "org-test",
            deploymentProfile: "managed-default",
            sessionAuth: null
          },
          saving: false,
          clearingWorkspace: false,
          onSave,
          // A managed user must be able to save without ever running this --
          // it previously gated Save behind a control that only exists in
          // the advanced settings section.
          onValidateConnection: async () => ({ ok: true }),
          onSignIn,
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    // Before sign-in, Save must still be disabled with a hint pointing at sign-in.
    assert.equal(findPressableForText(renderer.root, "Save and Continue").props.disabled, true);
    findTextNode(renderer.root, "Sign in before saving and continuing.");

    await act(async () => {
      await findPressableForText(renderer.root, "Join Workspace").props.onPress();
    });

    findTextNode(renderer.root, "Session status: Active");

    // No detour through "Show advanced setup" / "Run Connection Check" needed.
    assert.equal(
      renderer.root.findAll((node) => node.type === Text && getTextContent(node) === "Run Connection Check before saving.").length,
      0
    );
    assert.equal(findPressableForText(renderer.root, "Save and Continue").props.disabled, false);

    await act(async () => {
      findPressableForText(renderer.root, "Save and Continue").props.onPress();
    });

    assert.equal(savedConfigs.length, 1);
    assert.equal(savedConfigs[0].deploymentProfile, "managed-default");
    assert.equal(savedConfigs[0].sessionAuth?.accessToken, "session-token");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("backend config screen keeps the advanced back button active while saving", async () => {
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
          onSignIn: async () => ({ ok: true }),
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    await act(async () => {
      findPressableForText(renderer.root, "Show advanced setup").props.onPress();
    });

    await act(async () => {
      renderer.update(
        React.createElement(BackendConfigScreen, {
          initialConfig: {
            authToken: "invite-code-123",
            baseUrl: "https://backend.test",
            orgId: "org-test",
            deploymentProfile: "managed",
            sessionAuth: null
          },
          saving: true,
          clearingWorkspace: false,
          onSave: async () => ({ ok: true }),
          onValidateConnection: async () => ({ ok: true }),
          onSignIn: async () => ({ ok: true }),
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    const backButton = findPressableForText(renderer.root, "Back to core settings");
    assert.notEqual(backButton.props.disabled, true);
    assert.equal(backButton.props.accessibilityRole, "button");
    assert.equal(backButton.props.accessibilityLabel, "Back to core settings");

    await act(async () => {
      backButton.props.onPress();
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

test("backend config screen returns to core settings from Android hardware back", async () => {
  let renderer;
  const previousPlatform = reactNativeStub.Platform.OS;
  try {
    reactNativeStub.Platform.OS = "android";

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
          onSignIn: async () => ({ ok: true }),
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    await act(async () => {
      findPressableForText(renderer.root, "Show advanced setup").props.onPress();
    });

    await act(async () => {
      const handled = fireHardwareBackPress();
      assert.equal(handled, true);
    });

    findTextNode(renderer.root, "Show advanced setup");
  } finally {
    reactNativeStub.Platform.OS = previousPlatform;
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("backend config screen signs out from the main settings view", async () => {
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
            sessionAuth: {
              accessToken: "session-token"
            }
          },
          saving: false,
          clearingWorkspace: false,
          onSave: async () => ({ ok: true }),
          onValidateConnection: async () => ({ ok: true }),
          onSignIn: async () => ({ ok: true }),
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    findTextNode(renderer.root, "Session status: Active");

    await act(async () => {
      await findPressableForText(renderer.root, "Sign Out").props.onPress();
    });

    findTextNode(renderer.root, "Session status: Not signed in");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("backend config sections render signing and pricing states", async () => {
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(BackendConfigSessionSection, {
            authToken: "invite-code-123",
            saving: false,
            hasSession: false,
            signingIn: true,
            signInStatus: {
              state: "error",
              message: "Join failed"
            },
            canRunSignIn: true,
            canRunSignOut: false,
            onAuthTokenChange: () => {},
            onSignInPress: () => {},
            onSignOutPress: () => {}
          }),
          React.createElement(BackendConfigPricingSection, {
            defaultLaborRate: "125",
            defaultLaborRateAmount: 125,
            saving: false,
            onDefaultLaborRateChange: () => {}
          })
        )
      );
    });

    findTextNode(renderer.root, "Joining...");
    findTextNode(renderer.root, "Join failed");
    findTextNode(renderer.root, "Saved default");
    findTextNode(renderer.root, "$125.00/hr");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("backend config screen exercises advanced deployment controls and presets", async () => {
  const connectionAttempts = [];
  const onValidateConnection = async (config) => {
    connectionAttempts.push(config);
    if (connectionAttempts.length === 1) {
      return {
        ok: false,
        message: "Simulated connection failure"
      };
    }

    return {
      ok: true,
      message: "Connection looks good. You can continue."
    };
  };

  const savedConfigs = [];
  const onSave = async (config) => {
    savedConfigs.push(config);
    return { ok: true };
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(BackendConfigScreen, {
          initialConfig: {
            authToken: "invite-code-123",
            baseUrl: "https://backend.example",
            orgId: "org-advanced",
            deploymentProfile: "enterprise_custom",
            customBaseUrl: "https://backend.example",
            customOrgId: "org-advanced",
            sessionAuth: null
          },
          saving: false,
          clearingWorkspace: false,
          onSave,
          onValidateConnection,
          onSignIn: async () => ({
            ok: true,
            message: "Session sign-in succeeded. You can continue.",
            sessionAuth: {
              accessToken: "session-token"
            }
          }),
          onSignOut: async () => ({ ok: true }),
          onClearWorkspace: async () => ({ ok: true })
        })
      );
    });

    await act(async () => {
      await findPressableForText(renderer.root, "Join Workspace").props.onPress();
    });

    await act(async () => {
      findPressableForText(renderer.root, "Show advanced setup").props.onPress();
    });

    await act(async () => {
      findPressableForText(renderer.root, "Clear Workspace Data").props.onPress();
    });

    await act(async () => {
      findPressableForText(renderer.root, "Unlock Admin Mode").props.onPress();
    });

    await act(async () => {
      findPressableForText(renderer.root, "Managed").props.onPress();
    });

    await act(async () => {
      findPressableForText(renderer.root, "Enterprise Custom").props.onPress();
    });

    await act(async () => {
      findTextInputForPlaceholder(renderer.root, "https://api.tradeflow.example").props.onChangeText("https://backend.example");
      findTextInputForPlaceholder(renderer.root, "workspace code").props.onChangeText("org-advanced");
    });

    await act(async () => {
      findPressableForText(renderer.root, "Local Dev Loopback: Blocked").props.onPress();
    });

    await act(async () => {
      await findPressableForText(renderer.root, "Run Connection Check").props.onPress();
    });

    findTextNode(renderer.root, "Simulated connection failure");

    await act(async () => {
      await findPressableForText(renderer.root, "Retry Connection Check").props.onPress();
    });

    findTextNode(renderer.root, "Connection looks good. You can continue.");

    await act(async () => {
      findPressableForText(renderer.root, "Save and Continue").props.onPress();
    });

    assert.equal(savedConfigs.length, 1);
    assert.equal(savedConfigs[0].deploymentProfile, "enterprise-custom");
    assert.equal(savedConfigs[0].baseUrl, "https://backend.example");
    assert.equal(savedConfigs[0].orgId, "org-advanced");
    assert.equal(savedConfigs[0].defaultLaborRate, null);
    assert.equal(savedConfigs[0].allowCustomLocalDev, true);

    await act(async () => {
      findPressableForText(renderer.root, "Use Emulator Setup").props.onPress();
    });

    await act(async () => {
      findPressableForText(renderer.root, "Use Localhost Setup").props.onPress();
    });

    assert.equal(findTextInputForPlaceholder(renderer.root, "https://api.tradeflow.example").props.value, "http://localhost:4180");
    assert.equal(findTextInputForPlaceholder(renderer.root, "workspace code").props.value, "org-demo");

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

test("backend config components render hero, session, pricing, and deployment states", async () => {
  let heroRenderer;
  let sessionRenderer;
  let pricingRenderer;
  let managedRenderer;
  let customRenderer;

  try {
    await act(async () => {
      heroRenderer = TestRenderer.create(React.createElement(BackendConfigHeroCard));
    });
    findTextNode(heroRenderer.root, "tradeflow");
    findTextNode(heroRenderer.root, "App Setup");
    findTextNode(heroRenderer.root, "Enter your company access code to connect.");

    await act(async () => {
      sessionRenderer = TestRenderer.create(
        React.createElement(BackendConfigSessionSection, {
          authToken: "invite-code-123",
          saving: false,
          hasSession: true,
          signingIn: false,
          signInStatus: { state: "success", message: "Signed in.", validatedKey: "" },
          canRunSignIn: true,
          canRunSignOut: true,
          onAuthTokenChange: () => {},
          onSignInPress: () => {},
          onSignOutPress: () => {}
        })
      );
    });
    findTextNode(sessionRenderer.root, "Session status: Active");
    findTextNode(sessionRenderer.root, "Signed in.");
    findPressableForText(sessionRenderer.root, "Sign Out");

    await act(async () => {
      sessionRenderer.update(
        React.createElement(BackendConfigSessionSection, {
          authToken: "invite-code-123",
          saving: false,
          hasSession: false,
          signingIn: true,
          signInStatus: { state: "error", message: "Bad access code.", validatedKey: "" },
          canRunSignIn: false,
          canRunSignOut: false,
          onAuthTokenChange: () => {},
          onSignInPress: () => {},
          onSignOutPress: () => {}
        })
      );
    });
    findTextNode(sessionRenderer.root, "Session status: Not signed in");
    findTextNode(sessionRenderer.root, "Joining...");
    findTextNode(sessionRenderer.root, "Bad access code.");

    await act(async () => {
      pricingRenderer = TestRenderer.create(
        React.createElement(BackendConfigPricingSection, {
          defaultLaborRate: "142.5",
          defaultLaborRateAmount: 142.5,
          saving: false,
          onDefaultLaborRateChange: () => {}
        })
      );
    });
    findTextNode(pricingRenderer.root, "Saved default");
    findTextNode(pricingRenderer.root, "$142.50/hr");
    findTextNode(pricingRenderer.root, "Organization Default Labor Rate");

    await act(async () => {
      managedRenderer = TestRenderer.create(
        React.createElement(BackendConfigDeploymentSection, {
          // The screen always normalizes to the canonical profile value before
          // rendering this component (see storage/backend-config-policy.js);
          // exercise that canonical value here rather than the legacy alias.
          deploymentProfile: "managed-default",
          adminMode: false,
          showSaveButton: false,
          saving: false,
          hasSession: false,
          allowCustomLocalDev: false,
          customBaseUrl: "http://localhost:4180",
          customOrgId: "org-demo",
          managedBaseUrl: "http://localhost:4180",
          managedOrgId: "org-demo",
          validationError: "",
          connectionStatus: { state: "checking", message: "", validatedKey: "" },
          canRunConnectionCheck: true,
          canSave: false,
          saveHint: "",
          onToggleAdminMode: () => {},
          onSetManagedProfile: () => {},
          onSetCustomProfile: () => {},
          onCustomBaseUrlChange: () => {},
          onCustomOrgIdChange: () => {},
          onToggleLocalDev: () => {},
          onUseEmulatorPreset: () => {},
          onUseLocalhostPreset: () => {},
          onRunConnectionCheck: () => {},
          canRunClearWorkspace: false,
          clearingWorkspace: false,
          onClearWorkspacePress: () => {},
          onSavePress: () => {}
        })
      );
    });
    findTextNode(managedRenderer.root, "Managed Server");
    findTextNode(managedRenderer.root, "Managed Workspace");
    findTextNode(managedRenderer.root, "Checking...");
    assert.equal(managedRenderer.root.findAll((node) => node.type === Pressable && getTextContent(node) === "Save and Continue").length, 0);
    // A managed crew must not see the enterprise-custom endpoint editor, and
    // the "Managed" profile button must read as already-selected/disabled.
    assert.equal(managedRenderer.root.findAll((node) => getTextContent(node) === "Custom Server Address").length, 0);
    assert.equal(findPressableForText(managedRenderer.root, "Managed").props.disabled, true);

    await act(async () => {
      customRenderer = TestRenderer.create(
        React.createElement(BackendConfigDeploymentSection, {
          // Canonical value for the enterprise-custom profile (see note above).
          deploymentProfile: "enterprise-custom",
          adminMode: false,
          showSaveButton: true,
          saving: false,
          hasSession: true,
          allowCustomLocalDev: false,
          customBaseUrl: "https://api.tradeflow.example",
          customOrgId: "org-advanced",
          managedBaseUrl: "http://localhost:4180",
          managedOrgId: "org-demo",
          validationError: "Custom server address failed validation.",
          connectionStatus: { state: "error", message: "Connection failed.", validatedKey: "" },
          canRunConnectionCheck: true,
          canSave: true,
          saveHint: "Save after the connection check succeeds.",
          onToggleAdminMode: () => {},
          onSetManagedProfile: () => {},
          onSetCustomProfile: () => {},
          onCustomBaseUrlChange: () => {},
          onCustomOrgIdChange: () => {},
          onToggleLocalDev: () => {},
          onUseEmulatorPreset: () => {},
          onUseLocalhostPreset: () => {},
          onRunConnectionCheck: () => {},
          canRunClearWorkspace: true,
          clearingWorkspace: false,
          onClearWorkspacePress: () => {},
          onSavePress: () => {}
        })
      );
    });
    exercisePressableStyles(heroRenderer.root);
    exercisePressableStyles(sessionRenderer.root);
    exercisePressableStyles(pricingRenderer.root);
    exercisePressableStyles(managedRenderer.root);
    exercisePressableStyles(customRenderer.root);
    findTextNode(customRenderer.root, "Admin mode is required to edit enterprise custom endpoints.");
    findTextNode(customRenderer.root, "Custom server address failed validation.");
    findTextNode(customRenderer.root, "Connection failed.");
    findTextNode(customRenderer.root, "Reset to Emulator Setup");
    findTextNode(customRenderer.root, "Retry Connection Check");
    findTextNode(customRenderer.root, "Clear Workspace Data");
    findTextNode(customRenderer.root, "Save and Continue");
  } finally {
    for (const renderer of [customRenderer, managedRenderer, pricingRenderer, sessionRenderer, heroRenderer].filter(Boolean)) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});
