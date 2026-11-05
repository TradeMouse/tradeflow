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

const linkingCalls = [];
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
    async openURL(url) {
      linkingCalls.push(String(url));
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
const {
  BackendConfigBillingSection,
  BackendConfigTeamSection,
  shouldOfferUpgradeCheckout
} = mobileRequire("./src/screens/backend-config-components.js");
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

function collectPressables(renderer) {
  return renderer.root.findAll((node) => node.type === reactNativeStub.Pressable);
}

function pressableLabel(pressable) {
  return getTextContent(pressable);
}

test("shouldOfferUpgradeCheckout is true for free/pilot and false for paid active", () => {
  assert.equal(shouldOfferUpgradeCheckout({ planId: "free", billingStatus: "free" }), true);
  assert.equal(shouldOfferUpgradeCheckout({ planId: "free", billingStatus: "incomplete" }), true);
  assert.equal(shouldOfferUpgradeCheckout({ planId: "starter", billingStatus: "incomplete" }), true);
  assert.equal(shouldOfferUpgradeCheckout({ planId: "starter", billingStatus: "past_due" }), true);
  assert.equal(shouldOfferUpgradeCheckout({ planId: "starter", billingStatus: "active" }), false);
  assert.equal(shouldOfferUpgradeCheckout({ planId: "pro", billingStatus: "trialing" }), false);
  assert.equal(shouldOfferUpgradeCheckout(null), false);
});

test("BackendConfigBillingSection renders plan status and manage billing CTA for paid active", async () => {
  let renderer;
  await act(() => {
    renderer = TestRenderer.create(
      React.createElement(BackendConfigBillingSection, {
        billing: {
          planId: "starter",
          planDisplayName: "Starter",
          billingStatus: "active",
          entitled: true,
          smsUsedPeriod: 12,
          smsIncludedMonthly: 100,
          hasStripeCustomer: true
        },
        billingLoading: false,
        billingError: "",
        portalLoading: false,
        canManageBilling: true,
        canStartCheckout: true,
        onRefreshBilling: () => {},
        onManageBillingPress: () => {},
        onUpgradePress: () => {}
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
  assert.doesNotMatch(text, /Upgrade to Starter/);
  assert.doesNotMatch(text, /Upgrade to Pro/);
});

test("BackendConfigBillingSection shows upgrade CTAs for free pilot and hides Manage billing", async () => {
  const upgradeCalls = [];
  let renderer;
  await act(() => {
    renderer = TestRenderer.create(
      React.createElement(BackendConfigBillingSection, {
        billing: {
          planId: "free",
          planDisplayName: "Pilot",
          billingStatus: "free",
          entitled: true,
          smsUsedPeriod: 0,
          smsIncludedMonthly: 100,
          hasStripeCustomer: false
        },
        billingLoading: false,
        billingError: "",
        portalLoading: false,
        checkoutLoading: false,
        canManageBilling: true,
        canStartCheckout: true,
        onRefreshBilling: () => {},
        onManageBillingPress: () => {},
        onUpgradePress: (planId) => {
          upgradeCalls.push(planId);
        }
      })
    );
  });

  const text = renderer.root
    .findAll((node) => node.type === reactNativeStub.Text)
    .map(getTextContent)
    .join(" ");
  assert.match(text, /Pilot/);
  assert.match(text, /Upgrade to Starter/);
  assert.match(text, /Upgrade to Pro/);
  assert.match(text, /Stripe Checkout/);
  assert.doesNotMatch(text, /Manage billing/);

  const pressables = collectPressables(renderer);
  const starter = pressables.find((node) => /Upgrade to Starter/.test(pressableLabel(node)));
  const pro = pressables.find((node) => /Upgrade to Pro/.test(pressableLabel(node)));
  assert.ok(starter);
  assert.ok(pro);

  await act(() => {
    starter.props.onPress();
  });
  await act(() => {
    pro.props.onPress();
  });
  assert.deepEqual(upgradeCalls, ["starter", "pro"]);
});

test("BackendConfigBillingSection upgrade press calls checkout handler with plan id", async () => {
  const upgradeCalls = [];
  let renderer;
  await act(() => {
    renderer = TestRenderer.create(
      React.createElement(BackendConfigBillingSection, {
        billing: {
          planId: "free",
          planDisplayName: "Pilot",
          billingStatus: "free",
          entitled: true,
          hasStripeCustomer: false
        },
        billingLoading: false,
        billingError: "",
        portalLoading: false,
        canManageBilling: false,
        canStartCheckout: true,
        onRefreshBilling: () => {},
        onManageBillingPress: () => {},
        onUpgradePress: (planId) => upgradeCalls.push(planId)
      })
    );
  });

  const starter = collectPressables(renderer).find((node) =>
    /Upgrade to Starter/.test(pressableLabel(node))
  );
  await act(() => {
    starter.props.onPress();
  });
  assert.deepEqual(upgradeCalls, ["starter"]);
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
        if (String(url).includes("/api/members")) {
          if ((init?.method || "GET") === "POST") {
            return {
              accessCode: "tf_invite",
              inviteLink: "https://api.example/join?accessCode=tf_invite",
              member: { memberId: "mem_1", displayName: "Alex", role: "member", status: "invited" },
              members: []
            };
          }
          if ((init?.method || "GET") === "DELETE") {
            return { member: { memberId: "mem_1", status: "revoked" }, members: [] };
          }
          return {
            members: [{ memberId: "mem_owner", role: "owner", status: "active" }],
            canManage: true,
            seatLimit: 2,
            seatUsed: 1
          };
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

    const members = await client.listMembers();
    assert.equal(members.canManage, true);
    const invite = await client.inviteMember({ displayName: "Alex" });
    assert.equal(invite.accessCode, "tf_invite");
    const revoked = await client.revokeMember("mem_1");
    assert.equal(revoked.member.status, "revoked");

    assert.ok(calls.some((call) => call.url.endsWith("/api/billing")));
    assert.ok(calls.some((call) => call.url.endsWith("/api/billing/portal") && call.method === "POST"));
    assert.ok(calls.some((call) => call.url.endsWith("/api/billing/checkout") && call.method === "POST"));
    assert.ok(calls.some((call) => call.url.endsWith("/api/members") && call.method === "GET"));
    assert.ok(calls.some((call) => call.url.endsWith("/api/members") && call.method === "POST"));
    assert.ok(calls.some((call) => call.url.endsWith("/api/members/mem_1") && call.method === "DELETE"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("BackendConfigScreen free plan upgrade calls checkout and opens URL", async () => {
  linkingCalls.length = 0;
  const checkoutCalls = [];
  const screenStub = {
    ...reactNativeStub,
    BackHandler: {
      addEventListener() {
        return { remove() {} };
      }
    },
    Keyboard: { dismiss() {} },
    KeyboardAvoidingView: createStubComponent("KeyboardAvoidingView"),
    ScrollView: createStubComponent("ScrollView"),
    Alert: { alert() {} }
  };

  const restoreStubs = installModuleLoadStubs({
    react: React,
    "react-native": screenStub
  });
  const restoreTranspiler = installMobileSourceTranspiler();
  let BackendConfigScreen;
  try {
    BackendConfigScreen = mobileRequire("./src/screens/backend-config-screen.js").BackendConfigScreen;
  } finally {
    restoreTranspiler();
    restoreStubs();
  }

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(BackendConfigScreen, {
        initialConfig: {
          authToken: "invite-code-123",
          baseUrl: "https://backend.test",
          orgId: "org-test",
          deploymentProfile: "managed",
          sessionAuth: { accessToken: "session-token" }
        },
        saving: false,
        clearingWorkspace: false,
        onSave: async () => ({ ok: true }),
        onValidateConnection: async () => ({ ok: true }),
        onSignIn: async () => ({ ok: true }),
        onSignOut: async () => ({ ok: true }),
        onClearWorkspace: async () => ({ ok: true }),
        onFetchBilling: async () => ({
          billing: {
            planId: "free",
            planDisplayName: "Pilot",
            billingStatus: "free",
            entitled: true,
            smsUsedPeriod: 0,
            smsIncludedMonthly: 100,
            hasStripeCustomer: false
          }
        }),
        onOpenBillingPortal: async () => ({
          portal: { portalUrl: "https://billing.stripe.com/p/session/test" }
        }),
        onCreateBillingCheckout: async ({ planId, interval }) => {
          checkoutCalls.push({ planId, interval });
          return {
            checkout: { checkoutUrl: `https://checkout.stripe.com/c/pay/${planId}` },
            billing: {
              planId,
              planDisplayName: planId === "pro" ? "Pro" : "Starter",
              billingStatus: "incomplete",
              entitled: true,
              hasStripeCustomer: true
            }
          };
        }
      })
    );
  });

  // Allow billing refresh effect to settle.
  await act(async () => {
    await Promise.resolve();
  });

  const text = renderer.root
    .findAll((node) => node.type === screenStub.Text)
    .map(getTextContent)
    .join(" ");
  assert.match(text, /Upgrade to Starter/);
  assert.match(text, /Upgrade to Pro/);

  const starter = renderer.root
    .findAll((node) => node.type === screenStub.Pressable)
    .find((node) => /Upgrade to Starter/.test(getTextContent(node)));
  assert.ok(starter);

  await act(async () => {
    await starter.props.onPress();
  });

  assert.deepEqual(checkoutCalls, [{ planId: "starter", interval: "month" }]);
  assert.deepEqual(linkingCalls, ["https://checkout.stripe.com/c/pay/starter"]);
});

test("BackendConfigTeamSection lists members and exposes invite/remove for owners", async () => {
  const revokeCalls = [];
  let renderer;
  await act(() => {
    renderer = TestRenderer.create(
      React.createElement(BackendConfigTeamSection, {
        members: [
          {
            memberId: "mem_owner",
            userId: "user-owner",
            displayName: "Owner",
            role: "owner",
            status: "active"
          },
          {
            memberId: "mem_alex",
            userId: "user-mem_alex",
            displayName: "Alex",
            role: "member",
            status: "invited"
          }
        ],
        seatLimit: 2,
        seatUsed: 2,
        canManage: true,
        membersLoading: false,
        membersError: "",
        inviteName: "Sam",
        inviting: false,
        lastInvite: {
          accessCode: "tf_example",
          inviteLink: "https://api.example/join?accessCode=tf_example"
        },
        revokingMemberId: "",
        onInviteNameChange: () => {},
        onRefreshMembers: () => {},
        onInvitePress: () => {},
        onRevokePress: (member) => {
          revokeCalls.push(member.memberId);
        }
      })
    );
  });

  const text = renderer.root
    .findAll((node) => node.type === reactNativeStub.Text)
    .map(getTextContent)
    .join(" ");
  assert.match(text, /Team/);
  assert.match(text, /2 \/ 2 seats/);
  assert.match(text, /Alex/);
  assert.match(text, /invite pending/);
  assert.match(text, /tf_example/);
  assert.match(text, /Create invite/);

  const remove = collectPressables(renderer).find((node) => /Remove/.test(pressableLabel(node)));
  assert.ok(remove);
  await act(() => {
    remove.props.onPress();
  });
  assert.deepEqual(revokeCalls, ["mem_alex"]);
});
