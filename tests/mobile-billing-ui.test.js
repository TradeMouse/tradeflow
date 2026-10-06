import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import TestRenderer from "react-test-renderer";
import {
  installMobileSourceTranspiler,
  installModuleLoadStubs,
  mobileRequire
} from "./helpers/mobile-source-loader.js";

const { act } = TestRenderer;

globalThis.__DEV__ = false;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createStubComponent(name) {
  function StubComponent(props) {
    return React.createElement(name, props);
  }
  StubComponent.displayName = name;
  return StubComponent;
}

const reactNativeStub = {
  Pressable: createStubComponent("Pressable"),
  StyleSheet: {
    create(value) {
      return value;
    }
  },
  Text: createStubComponent("Text"),
  TextInput: createStubComponent("TextInput"),
  View: createStubComponent("View"),
  Image: createStubComponent("Image"),
  Linking: {
    async openURL() {
      return true;
    }
  },
  Platform: {
    OS: "ios",
    select(options) {
      return options?.ios ?? options?.default;
    }
  }
};

const restoreModuleLoadStubs = installModuleLoadStubs({
  react: React,
  "react-native": reactNativeStub
});
const restoreMobileSourceTranspiler = installMobileSourceTranspiler();
const { BackendConfigBillingSection } = mobileRequire("./src/screens/backend-config-components.js");
const { toUserFacingErrorMessage } = mobileRequire("./src/ui/user-facing-error.js");
const { createTradeflowClient } = mobileRequire("./src/api/tradeflow-client.js");
restoreMobileSourceTranspiler();
restoreModuleLoadStubs();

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

test("BackendConfigBillingSection renders plan status and manage billing CTA", async () => {
  let renderer;
  await act(() => {
    renderer = TestRenderer.create(
      React.createElement(BackendConfigBillingSection, {
        billing: {
          planDisplayName: "Starter",
          billingStatus: "active",
          entitled: true,
          smsUsedPeriod: 12,
          smsIncludedMonthly: 100
        },
        billingLoading: false,
        billingError: "",
        portalLoading: false,
        canManageBilling: true,
        onRefreshBilling: () => {},
        onManageBillingPress: () => {}
      })
    );
  });

  const text = renderer.root
    .findAll((node) => node.type === reactNativeStub.Text)
    .map(getTextContent)
    .join(" ");
  assert.match(text, /Plan & billing/);
  assert.match(text, /Starter/);
  assert.match(text, /active/);
  assert.match(text, /12 \/ 100 SMS/);
  assert.match(text, /Manage billing/);
});

test("toUserFacingErrorMessage surfaces billing gate copy for 402", () => {
  const message = toUserFacingErrorMessage({
    status: 402,
    message: "Sending estimates is paused because payment is past due.",
    responsePayload: {
      code: "billing_entitlement_denied",
      error: "Sending estimates is paused because payment is past due. Update billing to continue."
    }
  }, { context: "approve_send" });

  assert.match(message, /past due/i);
  assert.match(message, /Update billing/i);
});

test("tradeflow client exposes billing endpoints", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init?.method || "GET", body: init?.body });
    return {
      ok: true,
      status: 200,
      headers: { get: () => "" },
      json: async () => {
        if (String(url).includes("/api/billing/portal")) {
          return { portal: { portalUrl: "https://billing.stripe.com/p/session/test" } };
        }
        if (String(url).includes("/api/billing/checkout")) {
          return { checkout: { checkoutUrl: "https://checkout.stripe.com/c/pay/test" } };
        }
        return {
          billing: {
            planId: "starter",
            billingStatus: "active",
            entitled: true
          }
        };
      }
    };
  };

  try {
    const client = createTradeflowClient({
      baseUrl: "http://localhost:4180",
      authToken: "dev-local-token",
      orgId: "org-demo"
    });

    const summary = await client.getBilling();
    assert.equal(summary.billing.planId, "starter");

    const portal = await client.createBillingPortalSession();
    assert.match(portal.portal.portalUrl, /billing\.stripe\.com/);

    const checkout = await client.createBillingCheckout({ planId: "pro", interval: "year" });
    assert.match(checkout.checkout.checkoutUrl, /checkout\.stripe\.com/);

    assert.ok(calls.some((call) => call.url.endsWith("/api/billing")));
    assert.ok(calls.some((call) => call.url.endsWith("/api/billing/portal") && call.method === "POST"));
    assert.ok(calls.some((call) => call.url.endsWith("/api/billing/checkout") && call.method === "POST"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
