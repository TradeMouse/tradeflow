import test from "node:test";
import assert from "node:assert/strict";
import { resolveRepositoryConfig, shouldUseHttpRepository } from "../apps/web/src/infrastructure/repository-config.js";

test("repository config defaults to http-first mode", () => {
  const config = resolveRepositoryConfig({});

  assert.equal(config.mode, "");
  assert.equal(config.baseUrl, "http://localhost:4180");
  assert.equal(config.authToken, "dev-local-token");
  assert.equal(config.orgId, "org-demo");
  assert.equal(shouldUseHttpRepository(config), true);
});

test("repository config supports explicit browser/local mode overrides", () => {
  const browserConfig = resolveRepositoryConfig({ mode: "browser" });
  const localConfig = resolveRepositoryConfig({ mode: "local" });

  assert.equal(shouldUseHttpRepository(browserConfig), false);
  assert.equal(shouldUseHttpRepository(localConfig), false);
});

test("repository config honors explicit useHttpRepository flag", () => {
  const forcedHttpConfig = resolveRepositoryConfig({ useHttpRepository: true });
  const forcedLocalConfig = resolveRepositoryConfig({ useHttpRepository: false });

  assert.equal(shouldUseHttpRepository(forcedHttpConfig), true);
  assert.equal(shouldUseHttpRepository(forcedLocalConfig), false);
});

