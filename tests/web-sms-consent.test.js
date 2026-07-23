import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const smsConsentScriptUrl = pathToFileURL(path.join(repoRoot, "apps/web/src/sms-consent.js")).href;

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

function createElementStub(id) {
  const listeners = new Map();

  return {
    id,
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    dataset: {},
    classList: createClassList(),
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
    checkValidity() {
      return true;
    },
    reportValidity() {
      return true;
    },
    reset() {
      if (id === "consentForm") {
        elements.fullName.value = "";
        elements.jobReference.value = "";
        elements.mobileNumber.value = "";
        elements.consentCheckbox.checked = false;
      }
    }
  };
}

const elements = {
  consentCheckbox: createElementStub("consentCheckbox"),
  consentForm: createElementStub("consentForm"),
  fullName: createElementStub("fullName"),
  jobReference: createElementStub("jobReference"),
  mobileNumber: createElementStub("mobileNumber"),
  statusBanner: createElementStub("statusBanner"),
  submitButton: createElementStub("submitButton"),
  successState: createElementStub("successState"),
  successText: createElementStub("successText")
};

function createLocalStorageStub() {
  const entries = new Map();

  return {
    getItem(key) {
      return entries.has(key) ? entries.get(key) : null;
    },
    setItem(key, value) {
      entries.set(key, String(value));
    },
    removeItem(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    }
  };
}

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

async function loadSmsConsentScript({ search = "", href = "https://tradeflow.test/sms-consent", fetchImpl } = {}) {
  for (const element of Object.values(elements)) {
    element.classList = createClassList();
    element.textContent = "";
    element.disabled = false;
    element.dataset = {};
  }

  elements.consentCheckbox.checked = false;
  elements.fullName.value = "";
  elements.jobReference.value = "";
  elements.mobileNumber.value = "";
  elements.submitButton.textContent = "";
  elements.submitButton.disabled = false;

  const windowStub = {
    location: { search, href },
    localStorage: createLocalStorageStub()
  };

  const restoreDocument = installGlobal("document", {
    getElementById(id) {
      return elements[id] || null;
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
    const importUrl = `${smsConsentScriptUrl}?t=${Date.now()}-${Math.random().toString(16).slice(2)}`;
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

test("sms consent page bootstraps a public issue session when loaded without a token", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      fetchCalls.push({
        url: url.toString(),
        method,
        body
      });

      if (url.toString() === "https://tradeflow.test/api/sms-consents/public" && method === "GET") {
        return {
          ok: true,
          json: async () => ({
            token: "public-issue-token",
            smsConsent: {
              status: "requested",
              issuedAt: "2026-07-23T12:00:00.000Z",
              requestedAt: "2026-07-23T12:00:00.000Z"
            }
          })
        };
      }

      if (url.toString() === "https://tradeflow.test/api/sms-consents?token=public-issue-token" && method === "POST") {
        return {
          ok: true,
          json: async () => ({
            smsConsent: {
              status: "approved",
              approvedAt: "2026-07-23T12:05:00.000Z",
              requestedPhone: "+15550006666"
            }
          })
        };
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://tradeflow.test/api/sms-consents/public");
    assert.equal(fetchCalls[0].method, "GET");
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.equal(elements.submitButton.disabled, true);

    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.consentCheckbox.checked = true;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });

    assert.equal(elements.submitButton.disabled, false);

    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].url, "https://tradeflow.test/api/sms-consents?token=public-issue-token");
    assert.equal(fetchCalls[1].method, "POST");
    assert.deepEqual(fetchCalls[1].body, {
      approved: true,
      approvedByName: "Alex Rivera",
      mobile: "+15550006666",
      reference: "",
      consent: true
    });
    assert.equal(elements.consentForm.classList.contains("hidden"), true);
    assert.match(elements.successText.textContent, /Consent recorded\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page prefills the phone number from lookup results", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=lookup-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        smsConsent: {
          status: "requested",
          requestedPhone: "+15550006666",
          requestedAt: "2026-07-23T12:00:00.000Z"
        }
      })
    })
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.mobileNumber.value, "+15550006666");
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
  } finally {
    harness.cleanup();
  }
});
