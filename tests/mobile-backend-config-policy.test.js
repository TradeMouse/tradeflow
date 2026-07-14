import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BACKEND_POLICY,
  DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
  DEPLOYMENT_PROFILE_MANAGED,
  normalizeBackendProfileConfig,
  normalizeDeploymentProfile,
  resolveManagedBackendConfig,
  validateDeploymentProfileConfig
} from "../apps/mobile/src/storage/backend-config-policy.js";

test("backend config policy resolves managed defaults", () => {
  const managed = resolveManagedBackendConfig(DEFAULT_BACKEND_POLICY);
  assert.equal(managed.baseUrl, "http://localhost:4180");
  assert.equal(managed.orgId, "org-demo");
});

test("backend config policy keeps managed profile as default", () => {
  const normalized = normalizeBackendProfileConfig({
    authToken: "abc"
  });

  assert.equal(normalized.deploymentProfile, DEPLOYMENT_PROFILE_MANAGED);
  assert.equal(normalized.baseUrl, "http://localhost:4180");
  assert.equal(normalized.orgId, "org-demo");
  assert.equal(normalized.customBaseUrl, "http://localhost:4180");
  assert.equal(normalized.customOrgId, "org-demo");
  assert.equal(normalized.allowCustomLocalDev, false);
});

test("backend config policy normalizes explicit profile values and managed defaults", () => {
  assert.equal(normalizeDeploymentProfile("managed"), DEPLOYMENT_PROFILE_MANAGED);
  assert.equal(normalizeDeploymentProfile("enterprise_custom"), DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM);
  assert.equal(
    normalizeDeploymentProfile("unexpected", DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM),
    DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM
  );

  const managed = resolveManagedBackendConfig({
    managedBaseUrl: "https://managed.tradeflow.example/",
    managedOrgId: " org-managed "
  });

  assert.equal(managed.baseUrl, "https://managed.tradeflow.example");
  assert.equal(managed.orgId, "org-managed");

  const normalized = normalizeBackendProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://ops.enterprise.example",
    customOrgId: "org-enterprise",
    allowCustomLocalDev: false
  }, {
    allowCustomLocalDev: true
  });

  assert.equal(normalized.allowCustomLocalDev, true);
  assert.equal(normalized.deploymentProfile, DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM);
});

test("backend config policy accepts https custom enterprise domain endpoint", () => {
  const validation = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://ops.enterprise.example",
    customOrgId: "org-enterprise"
  });

  assert.equal(validation.ok, true);
  assert.equal(validation.baseUrl, "https://ops.enterprise.example");
});

test("backend config policy rejects non-local http custom endpoints", () => {
  const validation = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "http://ops.enterprise.example",
    customOrgId: "org-enterprise"
  });

  assert.equal(validation.ok, false);
  assert.match(validation.error, /must use https/i);
});

test("backend config policy rejects raw ip custom endpoints", () => {
  const validation = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://192.168.1.44:4180",
    customOrgId: "org-enterprise"
  });

  assert.equal(validation.ok, false);
  assert.match(validation.error, /domain hostname/i);
});

test("backend config policy rejects single-label non-local hostnames", () => {
  const validation = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://internal-backend",
    customOrgId: "org-enterprise"
  });

  assert.equal(validation.ok, false);
  assert.match(validation.error, /fully qualified domain hostname/i);
});

test("backend config policy blocks local loopback custom endpoints by default", () => {
  const validation = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "http://10.0.2.2:4180",
    customOrgId: "org-enterprise"
  });

  assert.equal(validation.ok, false);
  assert.match(validation.error, /loopback/i);
});

test("backend config policy allows local loopback custom endpoints when explicitly enabled", () => {
  const validation = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "http://10.0.2.2:4180",
    customOrgId: "org-enterprise",
    allowCustomLocalDev: true
  }, {
    allowCustomLocalDev: true
  });

  assert.equal(validation.ok, true);
  assert.equal(validation.baseUrl, "http://10.0.2.2:4180");
});

test("backend config policy enforces optional custom domain suffix allow-list", () => {
  const blocked = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://ops.other-vendor.example",
    customOrgId: "org-enterprise"
  }, {
    policy: {
      allowedCustomDomainSuffixes: ["enterprise.tradeflow.example"]
    }
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /allowed enterprise domain list/i);

  const exactMatch = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://enterprise.tradeflow.example",
    customOrgId: "org-enterprise"
  }, {
    policy: {
      allowedCustomDomainSuffixes: ["enterprise.tradeflow.example"]
    }
  });
  assert.equal(exactMatch.ok, true);

  const allowed = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://api.enterprise.tradeflow.example",
    customOrgId: "org-enterprise"
  }, {
    policy: {
      allowedCustomDomainSuffixes: ["enterprise.tradeflow.example"]
    }
  });
  assert.equal(allowed.ok, true);
});

test("backend config policy rejects invalid enterprise endpoints and accepts ipv6 loopback", () => {
  const missingBaseUrl = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customOrgId: "org-enterprise"
  });
  assert.equal(missingBaseUrl.ok, false);
  assert.match(missingBaseUrl.error, /Custom server address is required/i);

  const missingOrgId = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "https://ops.enterprise.example"
  });
  assert.equal(missingOrgId.ok, false);
  assert.match(missingOrgId.error, /Company workspace is required/i);

  const malformedUrl = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "not-a-url",
    customOrgId: "org-enterprise"
  });
  assert.equal(malformedUrl.ok, false);
  assert.match(malformedUrl.error, /full http\(s\) URL/i);

  const unsupportedProtocol = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "ftp://ops.enterprise.example",
    customOrgId: "org-enterprise"
  });
  assert.equal(unsupportedProtocol.ok, false);
  assert.match(unsupportedProtocol.error, /must use http or https/i);

  const ipv6Loopback = validateDeploymentProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "http://[::1]:4180",
    customOrgId: "org-enterprise",
    allowCustomLocalDev: true
  }, {
    allowCustomLocalDev: true
  });
  assert.equal(ipv6Loopback.ok, true);
  assert.equal(ipv6Loopback.host, "::1");
  assert.equal(ipv6Loopback.isLocalLoopback, true);
});

test("backend config policy normalizer fails closed to managed profile when custom profile is invalid", () => {
  const normalized = normalizeBackendProfileConfig({
    deploymentProfile: DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
    customBaseUrl: "http://insecure.enterprise.example",
    customOrgId: "org-enterprise"
  });

  assert.equal(normalized.deploymentProfile, DEPLOYMENT_PROFILE_MANAGED);
  assert.equal(normalized.baseUrl, "http://localhost:4180");
  assert.equal(normalized.orgId, "org-demo");
  assert.equal(normalized.customBaseUrl, "http://insecure.enterprise.example");
  assert.equal(normalized.customOrgId, "org-enterprise");
});

test("backend config policy normalizer preserves legacy custom shape via explicit profile model", () => {
  const normalized = normalizeBackendProfileConfig({
    baseUrl: "https://legacy.enterprise.example",
    orgId: "legacy-org"
  });

  assert.equal(normalized.deploymentProfile, DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM);
  assert.equal(normalized.baseUrl, "https://legacy.enterprise.example");
  assert.equal(normalized.orgId, "legacy-org");
  assert.equal(normalized.customBaseUrl, "https://legacy.enterprise.example");
  assert.equal(normalized.customOrgId, "legacy-org");
});
