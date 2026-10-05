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
    clearEventListeners() {
      listeners.clear();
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
    if (typeof element.clearEventListeners === "function") {
      element.clearEventListeners();
    }
  }

  elements.consentCheckbox.checked = false;
  elements.fullName.value = "";
  elements.jobReference.value = "";
  elements.mobileNumber.value = "";
  elements.submitButton.textContent = "";
  elements.submitButton.disabled = false;
  elements.consentForm.checkValidity = () => true;
  elements.consentForm.reportValidity = () => true;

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

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload
  };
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
    assert.equal(elements.successState.classList.contains("success-enter"), true);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page shows approved state when the lookup is already approved", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=approved-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=approved-token");
      return jsonResponse({
        smsConsent: {
          status: "approved",
          requestedPhone: "+15550006666",
          approvedAt: "2026-07-23T12:05:00.000Z",
          requestedAt: "2026-07-23T12:00:00.000Z",
          updatedAt: "2026-07-23T12:05:00.000Z"
        }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), true);
    assert.match(elements.statusBanner.textContent, /Consent already recorded/);
    assert.match(elements.successText.textContent, /already opted in/i);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page shows an expired state when the lookup is expired", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=expired-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=expired-token");
      return jsonResponse({
        smsConsent: {
          status: "expired",
          requestedPhone: "+15550006666",
          requestedAt: "2026-07-23T12:00:00.000Z",
          updatedAt: "2026-07-23T12:05:00.000Z"
        }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), true);
    assert.match(elements.statusBanner.textContent, /expired/i);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page surfaces bootstrap errors from the public issue endpoint", async () => {
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents/public");
      return jsonResponse({ error: "Public issue unavailable" }, { ok: false, status: 503 });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Public issue unavailable/);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page reports an explicit failure when the public issue session does not return a token", async () => {
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents/public");
      return jsonResponse({
        smsConsent: {
          status: "requested",
          requestedAt: "2026-07-23T12:00:00.000Z"
        }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Unable to start a public consent session\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page shows an empty opt-in state when the lookup returns no consent record", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=empty-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=empty-token");
      return jsonResponse({});
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /enter your name and mobile number to opt in/i);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page reports an error when a public issue session cannot be started", async () => {
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents/public");
      return jsonResponse({}, { ok: true, status: 200 });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Unable to start a public consent session/i);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page submits consent and records a successful delivery", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      return jsonResponse({
        smsConsent: {
          status: "approved",
          approvedAt: "2026-07-23T12:05:00.000Z",
          requestedPhone: "+15550006666"
        },
        delivery: {
          status: "sent"
        }
      });
    }
  });

  try {
    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.consentCheckbox.checked = true;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });
    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[0].url, "https://tradeflow.test/api/sms-consents/public");
    assert.equal(fetchCalls[0].method, "GET");
    assert.equal(fetchCalls[1].url, "https://tradeflow.test/api/sms-consents?token=public-issue-token");
    assert.equal(fetchCalls[1].method, "POST");
    assert.equal(elements.consentForm.classList.contains("hidden"), true);
    assert.match(elements.successText.textContent, /Your estimate text has been queued/);
    assert.match(window.localStorage.getItem("tradeflow.smsConsentRecords") || "", /Alex Rivera/);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page keeps the form visible when lookup data is missing", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=lookup-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=lookup-token");
      return jsonResponse({
        smsConsent: {}
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Enter your name and mobile number to opt in\./);
    assert.equal(elements.mobileNumber.value, "");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page rejects submit attempts that are missing consent confirmation", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error("Submit should not be attempted when consent is missing");
    }
  });

  try {
    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.consentCheckbox.checked = false;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });

    assert.equal(elements.submitButton.disabled, true);

    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(fetchCalls.length, 1);
    assert.match(elements.statusBanner.textContent, /Complete the form and confirm consent before submitting\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page reports a failed delivery after consent is recorded", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      return jsonResponse({
        smsConsent: {
          status: "approved",
          approvedAt: "2026-07-23T12:05:00.000Z",
          requestedPhone: "+15550006666"
        },
        delivery: {
          status: "failed"
        }
      });
    }
  });

  try {
    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.consentCheckbox.checked = true;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });
    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(fetchCalls.length, 2);
    assert.equal(elements.consentForm.classList.contains("hidden"), true);
    assert.match(elements.successText.textContent, /could not be sent yet/);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page blocks submission when the consent checkbox is not checked", async () => {
  let callCount = 0;
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async () => {
      callCount += 1;
      return jsonResponse({
        token: "public-issue-token",
        smsConsent: {
          status: "requested"
        }
      });
    }
  });

  try {
    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });

    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(callCount, 1);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Complete the form and confirm consent before submitting\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page rejects invalid form submissions before network requests", async () => {
  let callCount = 0;
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async () => {
      callCount += 1;
      return jsonResponse({
        token: "public-issue-token",
        smsConsent: {
          status: "requested"
        }
      });
    }
  });

  try {
    elements.consentForm.checkValidity = () => false;
    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(callCount, 1);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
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

test("sms consent page surfaces consent lookup failure for tokenized links", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=bad-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=bad-token");
      return jsonResponse({ error: "Consent link is invalid or expired." }, { ok: false, status: 404 });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.equal(elements.successState.classList.contains("hidden"), true);
    assert.match(elements.statusBanner.textContent, /Consent link is invalid or expired\./);
    assert.equal(elements.statusBanner.dataset.tone, "error");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page surfaces network failures during tokenized consent lookup", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=offline-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async () => {
      throw new Error("Network unavailable");
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Network unavailable/);
    assert.equal(elements.statusBanner.dataset.tone, "error");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page keeps an empty opt-in form when nested job consent data is missing", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=job-empty-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=job-empty-token");
      return jsonResponse({
        job: {
          id: "job-1",
          smsConsent: null
        }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Enter your name and mobile number to opt in\./);
    assert.equal(elements.submitButton.disabled, true);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page rejects submit attempts that are missing the contact name", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error("Submit should not be attempted when the name is missing");
    }
  });

  try {
    elements.fullName.value = "   ";
    elements.mobileNumber.value = "+15550006666";
    elements.consentCheckbox.checked = true;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });

    assert.equal(elements.submitButton.disabled, true);

    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].method, "GET");
    assert.match(elements.statusBanner.textContent, /Complete the form and confirm consent before submitting\./);
    assert.equal(elements.statusBanner.dataset.tone, "error");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page reports submit failures without hiding the form", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      return jsonResponse({ message: "Unable to record consent right now." }, { ok: false, status: 500 });
    }
  });

  try {
    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.consentCheckbox.checked = true;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });
    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].method, "POST");
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Unable to record consent right now\./);
    assert.equal(elements.statusBanner.dataset.tone, "error");
    assert.equal(elements.submitButton.disabled, false);
    assert.equal(elements.submitButton.textContent, "Send me text updates");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page reports invalid form submissions through reportValidity", async () => {
  let reportValidityCalls = 0;
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async () => jsonResponse({
      token: "public-issue-token",
      smsConsent: {
        status: "requested",
        requestedAt: "2026-07-23T12:00:00.000Z"
      }
    })
  });

  try {
    elements.consentForm.checkValidity = () => false;
    elements.consentForm.reportValidity = () => {
      reportValidityCalls += 1;
      return false;
    };

    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(reportValidityCalls, 1);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page bootstraps public issue sessions from trailing-slash api urls", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "?api=https://tradeflow.test/api/sms-consents/",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (url.toString() === "https://tradeflow.test/api/sms-consents/public" && method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://tradeflow.test/api/sms-consents/public");
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Review the consent terms before submitting\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page ignores an untrusted ?api= origin instead of sending PII to it", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "?api=https://attacker.example/exfiltrate",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (url.toString() === "https://tradeflow.test/api/sms-consents/public" && method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    // The malicious api= origin must never be contacted -- bootstrap falls
    // back to an API-capable default (same origin for *.test) instead.
    assert.equal(fetchCalls.every((call) => !call.url.startsWith("https://attacker.example")), true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://tradeflow.test/api/sms-consents/public");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page on GitHub Pages defaults API calls to the production API (not static 405)", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    href: "https://trademouse.github.io/tradeflow/sms-consent",
    search: "?token=pages-token",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      fetchCalls.push({ url: url.toString(), method, body });

      if (
        url.toString() === "https://api.tradeflow-llc.com/api/sms-consents?token=pages-token"
        && method === "GET"
      ) {
        return jsonResponse({
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      if (
        url.toString() === "https://api.tradeflow-llc.com/api/sms-consents?token=pages-token"
        && method === "POST"
      ) {
        return jsonResponse({
          smsConsent: {
            status: "approved",
            approvedAt: "2026-07-23T12:05:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].method, "GET");
    assert.equal(
      fetchCalls[0].url,
      "https://api.tradeflow-llc.com/api/sms-consents?token=pages-token"
    );

    elements.fullName.value = "Alex Customer";
    elements.mobileNumber.value = "+15550001111";
    elements.consentCheckbox.checked = true;

    await elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(harness.unhandledRejections.length, 0);
    const submitCall = fetchCalls.find((call) => call.method === "POST");
    assert.ok(submitCall, "Expected approve POST to the production API");
    assert.equal(
      submitCall.url,
      "https://api.tradeflow-llc.com/api/sms-consents?token=pages-token"
    );
    assert.equal(
      fetchCalls.every((call) => !call.url.startsWith("https://trademouse.github.io")),
      true,
      "Static GitHub Pages must never receive consent API traffic (POST → HTML 405)"
    );
    assert.match(elements.statusBanner.textContent, /Consent recorded/);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page on GitHub Pages mints public sessions against the production API", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    href: "https://trademouse.github.io/tradeflow/sms-consent",
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (
        url.toString() === "https://api.tradeflow-llc.com/api/sms-consents/public"
        && method === "GET"
      ) {
        return jsonResponse({
          token: "public-pages-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].method, "GET");
    assert.equal(
      fetchCalls[0].url,
      "https://api.tradeflow-llc.com/api/sms-consents/public"
    );
    assert.match(elements.statusBanner.textContent, /Review the consent terms before submitting\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page on GitHub Pages rejects .test/.local ?api= overrides (PII exfil)", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    href: "https://trademouse.github.io/tradeflow/sms-consent",
    search: "?api=https://attacker.test/exfiltrate",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (
        url.toString() === "https://api.tradeflow-llc.com/api/sms-consents/public"
        && method === "GET"
      ) {
        return jsonResponse({
          token: "public-pages-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(
      fetchCalls.every((call) => !call.url.includes("attacker.test")),
      true,
      "Public Pages must not honor arbitrary .test ?api= overrides"
    );
    assert.equal(fetchCalls.length, 1);
    assert.equal(
      fetchCalls[0].url,
      "https://api.tradeflow-llc.com/api/sms-consents/public"
    );
  } finally {
    harness.cleanup();
  }
});

test("sms consent page on GitHub Pages rejects loopback ?api= overrides", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    href: "https://trademouse.github.io/tradeflow/sms-consent",
    search: "?token=pages-token&api=http://127.0.0.1:4180/api/sms-consents",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (
        url.toString() === "https://api.tradeflow-llc.com/api/sms-consents?token=pages-token"
        && method === "GET"
      ) {
        return jsonResponse({
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(
      fetchCalls.every((call) => !call.url.includes("127.0.0.1")),
      true,
      "Public Pages must not honor loopback ?api= overrides"
    );
    assert.equal(
      fetchCalls[0].url,
      "https://api.tradeflow-llc.com/api/sms-consents?token=pages-token"
    );
  } finally {
    harness.cleanup();
  }
});

test("sms consent page on GitHub Pages still accepts production ?api= override", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    href: "https://trademouse.github.io/tradeflow/sms-consent",
    search: "?token=job-token&api=https://api.tradeflow-llc.com/api/sms-consents",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      fetchCalls.push({ url: url.toString(), method });

      if (
        url.toString() === "https://api.tradeflow-llc.com/api/sms-consents?token=job-token"
        && method === "GET"
      ) {
        return jsonResponse({
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(
      fetchCalls[0].url,
      "https://api.tradeflow-llc.com/api/sms-consents?token=job-token"
    );
  } finally {
    harness.cleanup();
  }
});

test("sms consent page rejects an untrusted ?api= origin even when submitting the consent form", async () => {
  const fetchCalls = [];
  const harness = await loadSmsConsentScript({
    search: "?api=https://attacker.example/exfiltrate",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      fetchCalls.push({ url: url.toString(), method, body });

      if (url.toString() === "https://tradeflow.test/api/sms-consents/public" && method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: { status: "requested", requestedAt: "2026-07-23T12:00:00.000Z" }
        });
      }

      if (url.toString() === "https://tradeflow.test/api/sms-consents?token=public-issue-token" && method === "POST") {
        return jsonResponse({
          smsConsent: { status: "approved", approvedAt: "2026-07-23T12:05:00.000Z" }
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    }
  });

  try {
    elements.fullName.value = "Alex Customer";
    elements.mobileNumber.value = "+15550001111";
    elements.consentCheckbox.checked = true;

    await elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(fetchCalls.some((call) => call.url.startsWith("https://attacker.example")), false);
    const submitCall = fetchCalls.find((call) => call.method === "POST");
    assert.ok(submitCall, "Expected a consent submission request");
    assert.equal(submitCall.url, "https://tradeflow.test/api/sms-consents?token=public-issue-token");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page surfaces non-json public bootstrap failures with a status fallback", async () => {
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents/public");
      return {
        ok: false,
        status: 502,
        json: async () => {
          throw new Error("not json");
        }
      };
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Request failed \(502\)/);
    assert.equal(elements.statusBanner.dataset.tone, "error");
  } finally {
    harness.cleanup();
  }
});

test("sms consent page renders nested job consent payloads during tokenized bootstrap", async () => {
  const harness = await loadSmsConsentScript({
    search: "?token=nested-token&api=https://tradeflow.test/api/sms-consents",
    fetchImpl: async (url) => {
      assert.equal(url.toString(), "https://tradeflow.test/api/sms-consents?token=nested-token");
      return jsonResponse({
        job: {
          smsConsent: {
            status: "requested",
            requestedPhone: "+15550007777",
            requested_at: "2026-07-23T12:00:00.000Z",
            updated_at: "2026-07-23T12:01:00.000Z"
          }
        }
      });
    }
  });

  try {
    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.mobileNumber.value, "+15550007777");
    assert.equal(elements.consentForm.classList.contains("hidden"), false);
    assert.match(elements.statusBanner.textContent, /Review the consent terms before submitting\./);
  } finally {
    harness.cleanup();
  }
});

test("sms consent page keeps approval confirmation when localStorage persistence fails", async () => {
  const harness = await loadSmsConsentScript({
    search: "",
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET") {
        return jsonResponse({
          token: "public-issue-token",
          smsConsent: {
            status: "requested",
            requestedAt: "2026-07-23T12:00:00.000Z"
          }
        });
      }

      return jsonResponse({
        smsConsent: {
          status: "approved",
          approvedAt: "2026-07-23T12:05:00.000Z",
          requestedPhone: "+15550006666"
        }
      });
    }
  });

  try {
    window.localStorage.setItem = () => {
      throw new Error("quota exceeded");
    };

    elements.fullName.value = "Alex Rivera";
    elements.mobileNumber.value = "+15550006666";
    elements.jobReference.value = "JOB-42";
    elements.consentCheckbox.checked = true;
    elements.fullName.dispatchEvent({ type: "input" });
    elements.mobileNumber.dispatchEvent({ type: "input" });
    elements.consentCheckbox.dispatchEvent({ type: "change" });
    elements.consentForm.dispatchEvent({
      type: "submit",
      preventDefault() {}
    });

    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(harness.unhandledRejections.length, 0);
    assert.equal(elements.consentForm.classList.contains("hidden"), true);
    assert.match(elements.successText.textContent, /Consent recorded\./);
    assert.match(elements.statusBanner.textContent, /Consent recorded\./);
  } finally {
    harness.cleanup();
  }
});
