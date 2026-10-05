import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const signoffScriptUrl = pathToFileURL(path.join(repoRoot, "apps/web/src/signoff.js")).href;

function createClassList() {
  const classes = new Set();

  return {
    add(...names) {
      for (const name of names) {
        if (name) {
          classes.add(name);
        }
      }
    },
    remove(...names) {
      for (const name of names) {
        classes.delete(name);
      }
    },
    toggle(name, force) {
      if (typeof force === "boolean") {
        if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return force;
      }

      if (classes.has(name)) {
        classes.delete(name);
        return false;
      }

      classes.add(name);
      return true;
    },
    contains(name) {
      return classes.has(name);
    }
  };
}

function createDomNodeStub() {
  const node = {
    className: "",
    textContent: "",
    dataset: {},
    classList: createClassList(),
    children: [],
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    append(...children) {
      node.children.push(...children);
    },
    replaceChildren() {
      node.children = [];
    }
  };
  return node;
}

function createElementStub(id) {
  const listeners = new Map();

  return {
    id,
    value: "",
    disabled: false,
    textContent: "",
    dataset: {},
    classList: createClassList(),
    children: [],
    addEventListener(type, handler) {
      const existing = listeners.get(type) || [];
      listeners.set(type, [...existing, handler]);
    },
    dispatchEvent(event) {
      const handlers = listeners.get(event?.type) || [];
      for (const handler of handlers) {
        handler.call(this, event);
      }
      return true;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren() {
      this.children = [];
    }
  };
}

const elements = {
  approvalForm: createElementStub("approvalForm"),
  approveButton: createElementStub("approveButton"),
  errorBanner: createElementStub("errorBanner"),
  lineItems: createElementStub("lineItems"),
  loadingState: createElementStub("loadingState"),
  noteInput: createElementStub("noteInput"),
  orgName: createElementStub("orgName"),
  statusBanner: createElementStub("statusBanner"),
  successState: createElementStub("successState"),
  successText: createElementStub("successText"),
  summaryText: createElementStub("summaryText"),
  totalText: createElementStub("totalText")
};

function installGlobal(name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value
  });

  return () => {
    if (!previous) {
      delete globalThis[name];
      return;
    }

    Object.defineProperty(globalThis, name, previous);
  };
}

async function loadSignoffScript({ search = "", href = "https://tradeflow.test/signoff", fetchImpl } = {}) {
  for (const element of Object.values(elements)) {
    element.classList = createClassList();
    element.textContent = "";
    element.value = "";
    element.disabled = false;
    element.dataset = {};
    element.children = [];
  }

  const windowStub = {
    location: { search, href }
  };

  const restoreDocument = installGlobal("document", {
    getElementById(id) {
      return elements[id] || null;
    },
    createElement() {
      return createDomNodeStub();
    },
    createDocumentFragment() {
      return createDomNodeStub();
    }
  });
  const restoreWindow = installGlobal("window", windowStub);
  const restoreFetch = installGlobal("fetch", fetchImpl || (async () => {
    throw new Error("fetch should not be called");
  }));

  const unhandledRejections = [];
  const onUnhandledRejection = (reason) => {
    unhandledRejections.push(reason);
  };
  process.on("unhandledRejection", onUnhandledRejection);

  try {
    const importUrl = `${signoffScriptUrl}?t=${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await import(importUrl);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    return {
      unhandledRejections,
      cleanup() {
        process.off("unhandledRejection", onUnhandledRejection);
        restoreFetch();
        restoreWindow();
        restoreDocument();
      }
    };
  } catch (error) {
    process.off("unhandledRejection", onUnhandledRejection);
    restoreFetch();
    restoreWindow();
    restoreDocument();
    throw error;
  }
}

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload
  };
}

test("sign-off page fetches the estimate from its own origin when no api= override is given", async () => {
  const fetchCalls = [];
  const harness = await loadSignoffScript({
    search: "?token=signoff-token-1",
    fetchImpl: async (url) => {
      fetchCalls.push(url.toString());
      return jsonResponse({
        estimate: { summary: "Faucet repair", lineItems: [], total: 95 },
        customerSignOff: { status: "pending" }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0], "https://tradeflow.test/api/customer-signoffs?token=signoff-token-1");
  } finally {
    harness.cleanup();
  }
});

test("sign-off page ignores an untrusted ?api= origin instead of leaking the approval token to it", async () => {
  const fetchCalls = [];
  const harness = await loadSignoffScript({
    search: "?token=signoff-token-1&api=https://attacker.example/exfiltrate",
    fetchImpl: async (url) => {
      fetchCalls.push(url.toString());
      return jsonResponse({
        estimate: { summary: "Faucet repair", lineItems: [], total: 95 },
        customerSignOff: { status: "pending" }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    // The attacker's origin must never be contacted with the token.
    assert.equal(fetchCalls.every((url) => !url.startsWith("https://attacker.example")), true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0], "https://tradeflow.test/api/customer-signoffs?token=signoff-token-1");
  } finally {
    harness.cleanup();
  }
});

test("sign-off page trusts an explicitly allowlisted production api= origin", async () => {
  const fetchCalls = [];
  const harness = await loadSignoffScript({
    search: "?token=signoff-token-1&api=https://api.tradeflow-llc.com/api/customer-signoffs",
    fetchImpl: async (url) => {
      fetchCalls.push(url.toString());
      return jsonResponse({
        estimate: { summary: "Faucet repair", lineItems: [], total: 95 },
        customerSignOff: { status: "pending" }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(
      fetchCalls[0],
      "https://api.tradeflow-llc.com/api/customer-signoffs?token=signoff-token-1"
    );
  } finally {
    harness.cleanup();
  }
});

test("sign-off page renders org display name when the API provides one", async () => {
  const harness = await loadSignoffScript({
    search: "?token=signoff-token-org",
    fetchImpl: async () => jsonResponse({
      orgDisplayName: "Northside Plumbing",
      estimate: { summary: "Water heater install", lineItems: [], total: 1200 },
      customerSignOff: { status: "pending" }
    })
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.orgName.textContent, "Estimate from Northside Plumbing");
    assert.equal(elements.summaryText.textContent, "Water heater install");
    assert.match(elements.totalText.textContent, /1,200|1200/);
  } finally {
    harness.cleanup();
  }
});

test("sign-off approval plays the branded success enter state", async () => {
  const harness = await loadSignoffScript({
    search: "?token=signoff-token-approve",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET") {
        return jsonResponse({
          estimate: {
            summary: "Drain clearing",
            lineItems: [{ description: "Service call", quantity: 1, unitPrice: 95, total: 95 }],
            total: 95,
            currency: "USD"
          },
          customerSignOff: { status: "pending" }
        });
      }

      return jsonResponse({
        estimate: {
          summary: "Drain clearing",
          lineItems: [{ description: "Service call", quantity: 1, unitPrice: 95, total: 95 }],
          total: 95,
          currency: "USD"
        },
        customerSignOff: {
          status: "signed_off",
          signedOffAt: "2026-07-23T15:00:00.000Z"
        }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.approvalForm.classList.contains("hidden"), false);

    elements.approvalForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(elements.approvalForm.classList.contains("hidden"), true);
    assert.equal(elements.successState.classList.contains("hidden"), false);
    assert.equal(elements.successState.classList.contains("success-enter"), true);
    assert.match(elements.successText.textContent, /Approval recorded/);
  } finally {
    harness.cleanup();
  }
});
