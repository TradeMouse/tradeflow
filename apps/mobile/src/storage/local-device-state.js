import { sanitizeString } from "../utils/sanitize.js";
import { normalizeSessionAuth } from "../utils/session-auth.js";

export function clearBackendCredentials(config = {}) {
  return {
    ...config,
    authToken: "",
    sessionAuth: null
  };
}

export function buildLocalDeviceContextFingerprint(config) {
  return JSON.stringify({
    baseUrl: sanitizeString(config?.baseUrl, ""),
    orgId: sanitizeString(config?.orgId, ""),
    deploymentProfile: sanitizeString(config?.deploymentProfile, ""),
    customBaseUrl: sanitizeString(config?.customBaseUrl, ""),
    customOrgId: sanitizeString(config?.customOrgId, ""),
    allowCustomLocalDev: Boolean(config?.allowCustomLocalDev)
  });
}

export function shouldResetLocalJobState(previousConfig, nextConfig) {
  const previousFingerprint = buildLocalDeviceContextFingerprint(previousConfig);
  const nextFingerprint = buildLocalDeviceContextFingerprint(nextConfig);
  if (previousFingerprint !== nextFingerprint) {
    return true;
  }

  const previousSessionAuth = normalizeSessionAuth(previousConfig?.sessionAuth);
  const nextSessionAuth = normalizeSessionAuth(nextConfig?.sessionAuth);
  return Boolean(previousSessionAuth) && !nextSessionAuth;
}
