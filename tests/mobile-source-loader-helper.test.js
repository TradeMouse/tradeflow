import assert from "node:assert/strict";
import test from "node:test";
import {
  Module,
  installMobileSourceTranspiler,
  installModuleLoadStubs,
  loadMobileModule
} from "./helpers/mobile-source-loader.js";

test("installMobileSourceTranspiler restores Module._extensions after use", () => {
  const originalJsExtension = Module._extensions[".js"];
  const restore = installMobileSourceTranspiler();

  assert.notEqual(Module._extensions[".js"], originalJsExtension);
  restore();
  assert.equal(Module._extensions[".js"], originalJsExtension);
});

test("installModuleLoadStubs restores Module._load after use", () => {
  const originalModuleLoad = Module._load;
  const restore = installModuleLoadStubs({
    "fake-stub-module": { ok: true }
  });

  assert.notEqual(Module._load, originalModuleLoad);
  restore();
  assert.equal(Module._load, originalModuleLoad);
});

test("loadMobileModule restores Module._extensions and Module._load after require", () => {
  const originalJsExtension = Module._extensions[".js"];
  const originalModuleLoad = Module._load;

  const loaded = loadMobileModule({
    modulePath: "./src/utils/sanitize.js",
    stubs: {
      "unused-stub": {}
    }
  });

  assert.equal(typeof loaded.sanitizeString, "function");
  assert.equal(Module._extensions[".js"], originalJsExtension);
  assert.equal(Module._load, originalModuleLoad);
});
