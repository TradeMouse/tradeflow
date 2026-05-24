export const DEPLOYMENT_PROFILE_MANAGED = "managed-default";
export const DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM = "enterprise-custom";

const DEFAULT_MANAGED_BASE_URL = "http://localhost:4180";
const DEFAULT_MANAGED_ORG_ID = "org-demo";

const DEFAULT_LOCAL_LOOPBACK_HOSTS = Object.freeze([
  "localhost",
  "127.0.0.1",
  "::1",
  "10.0.2.2",
  "10.0.3.2"
]);

export const DEFAULT_BACKEND_POLICY = Object.freeze({
  managedBaseUrl: DEFAULT_MANAGED_BASE_URL,
  managedOrgId: DEFAULT_MANAGED_ORG_ID,
  allowCustomLocalDev: false,
  allowedCustomDomainSuffixes: Object.freeze([]),
  localLoopbackHosts: DEFAULT_LOCAL_LOOPBACK_HOSTS
});

export function normalizeDeploymentProfile(value, fallback = DEPLOYMENT_PROFILE_MANAGED) {
  if (value === "managed") {
    return DEPLOYMENT_PROFILE_MANAGED;
  }
  if (value === "enterprise_custom") {
    return DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM;
  }

  if (value === DEPLOYMENT_PROFILE_MANAGED || value === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM) {
    return value;
  }

  return fallback;
}

export function resolveManagedBackendConfig(policy = DEFAULT_BACKEND_POLICY) {
  const normalizedPolicy = resolvePolicy(policy);
  return {
    baseUrl: normalizeBaseUrl(
      sanitizeString(normalizedPolicy.managedBaseUrl, DEFAULT_MANAGED_BASE_URL)
    ),
    orgId: sanitizeString(normalizedPolicy.managedOrgId, DEFAULT_MANAGED_ORG_ID)
  };
}

export function normalizeBackendProfileConfig(config = {}, options = {}) {
  const allowCustomLocalDevInput = selectAllowCustomLocalDev(config, options);
  const policy = resolvePolicy({
    ...(options.policy || {}),
    allowCustomLocalDev: allowCustomLocalDevInput
  });
  const managed = resolveManagedBackendConfig(policy);

  const customBaseUrl = normalizeBaseUrl(
    sanitizeString(config?.customBaseUrl ?? config?.baseUrl, managed.baseUrl)
  );
  const customOrgId = sanitizeString(config?.customOrgId ?? config?.orgId, managed.orgId);
  const requestedProfile = inferDeploymentProfile(config, managed);

  const validation = validateDeploymentProfileConfig({
    deploymentProfile: requestedProfile,
    customBaseUrl,
    customOrgId,
    allowCustomLocalDev: policy.allowCustomLocalDev
  }, {
    policy
  });

  const useCustomProfile = requestedProfile === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM && validation.ok;
  return {
    deploymentProfile: useCustomProfile
      ? DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM
      : DEPLOYMENT_PROFILE_MANAGED,
    baseUrl: useCustomProfile ? validation.baseUrl : managed.baseUrl,
    orgId: useCustomProfile ? customOrgId : managed.orgId,
    customBaseUrl,
    customOrgId,
    allowCustomLocalDev: policy.allowCustomLocalDev
  };
}

export function validateDeploymentProfileConfig(config = {}, options = {}) {
  const allowCustomLocalDevInput = selectAllowCustomLocalDev(config, options);
  const policy = resolvePolicy({
    ...(options.policy || {}),
    allowCustomLocalDev: allowCustomLocalDevInput
  });
  const profile = normalizeDeploymentProfile(config?.deploymentProfile);

  if (profile !== DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM) {
    return {
      ok: true,
      error: "",
      profile: DEPLOYMENT_PROFILE_MANAGED,
      baseUrl: "",
      host: "",
      isLocalLoopback: false
    };
  }

  const customBaseUrl = sanitizeString(config?.customBaseUrl ?? config?.baseUrl, "");
  if (!customBaseUrl) {
    return {
      ok: false,
      error: "Custom server address is required for enterprise profile.",
      profile,
      baseUrl: "",
      host: "",
      isLocalLoopback: false
    };
  }

  const customOrgId = sanitizeString(config?.customOrgId ?? config?.orgId, "");
  if (!customOrgId) {
    return {
      ok: false,
      error: "Company workspace is required for enterprise profile.",
      profile,
      baseUrl: "",
      host: "",
      isLocalLoopback: false
    };
  }

  return validateCustomEndpoint(customBaseUrl, policy, profile);
}

function validateCustomEndpoint(baseUrl, policy, profile) {
  let parsedUrl;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    return {
      ok: false,
      error: "Custom server address must be a full http(s) URL.",
      profile,
      baseUrl: "",
      host: "",
      isLocalLoopback: false
    };
  }

  const protocol = sanitizeString(parsedUrl.protocol, "").toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      ok: false,
      error: "Custom server address must use http or https.",
      profile,
      baseUrl: "",
      host: "",
      isLocalLoopback: false
    };
  }

  const host = normalizeHost(sanitizeString(parsedUrl.hostname, "").toLowerCase());
  const localLoopbackHosts = new Set(policy.localLoopbackHosts);
  const isLocalLoopback = localLoopbackHosts.has(host);

  if (isLocalLoopback) {
    if (!policy.allowCustomLocalDev) {
      return {
        ok: false,
        error: "Local loopback endpoint is blocked. Enable local dev loopback to allow it.",
        profile,
        baseUrl: "",
        host,
        isLocalLoopback
      };
    }

    return {
      ok: true,
      error: "",
      profile,
      baseUrl: normalizeBaseUrl(parsedUrl.toString()),
      host,
      isLocalLoopback
    };
  }

  if (protocol !== "https:") {
    return {
      ok: false,
      error: "Custom server address must use https for non-local hosts.",
      profile,
      baseUrl: "",
      host,
      isLocalLoopback: false
    };
  }

  if (isIpAddress(host)) {
    return {
      ok: false,
      error: "Custom server address must use a domain hostname, not a raw IP.",
      profile,
      baseUrl: "",
      host,
      isLocalLoopback: false
    };
  }

  if (!host.includes(".")) {
    return {
      ok: false,
      error: "Custom server address must use a fully qualified domain hostname.",
      profile,
      baseUrl: "",
      host,
      isLocalLoopback: false
    };
  }

  if (!isAllowedDomainHost(host, policy.allowedCustomDomainSuffixes)) {
    return {
      ok: false,
      error: "Custom server address host is not in the allowed enterprise domain list.",
      profile,
      baseUrl: "",
      host,
      isLocalLoopback: false
    };
  }

  return {
    ok: true,
    error: "",
    profile,
    baseUrl: normalizeBaseUrl(parsedUrl.toString()),
    host,
    isLocalLoopback: false
  };
}

function inferDeploymentProfile(config, managed) {
  const explicitProfile = normalizeDeploymentProfile(config?.deploymentProfile, "");
  if (explicitProfile) {
    return explicitProfile;
  }

  const legacyBaseUrl = normalizeBaseUrl(sanitizeString(config?.baseUrl, managed.baseUrl));
  const legacyOrgId = sanitizeString(config?.orgId, managed.orgId);
  if (legacyBaseUrl !== managed.baseUrl || legacyOrgId !== managed.orgId) {
    return DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM;
  }

  return DEPLOYMENT_PROFILE_MANAGED;
}

function resolvePolicy(policy) {
  const localLoopbackHosts = Array.isArray(policy?.localLoopbackHosts)
    ? policy.localLoopbackHosts
    : DEFAULT_LOCAL_LOOPBACK_HOSTS;

  const normalizedLoopbackHosts = [];
  for (const host of localLoopbackHosts) {
    const normalized = normalizeHost(sanitizeString(host, "").toLowerCase());
    if (normalized) {
      normalizedLoopbackHosts.push(normalized);
    }
  }

  const allowedCustomDomainSuffixes = Array.isArray(policy?.allowedCustomDomainSuffixes)
    ? policy.allowedCustomDomainSuffixes
    : [];
  const normalizedSuffixes = [];
  for (const suffix of allowedCustomDomainSuffixes) {
    const normalized = normalizeHost(sanitizeString(suffix, "").toLowerCase());
    if (normalized) {
      normalizedSuffixes.push(normalized);
    }
  }

  return {
    managedBaseUrl: sanitizeString(policy?.managedBaseUrl, DEFAULT_MANAGED_BASE_URL),
    managedOrgId: sanitizeString(policy?.managedOrgId, DEFAULT_MANAGED_ORG_ID),
    allowCustomLocalDev: Boolean(policy?.allowCustomLocalDev),
    allowedCustomDomainSuffixes: normalizedSuffixes,
    localLoopbackHosts: normalizedLoopbackHosts.length > 0
      ? normalizedLoopbackHosts
      : [...DEFAULT_LOCAL_LOOPBACK_HOSTS]
  };
}

function selectAllowCustomLocalDev(config, options) {
  if (Object.prototype.hasOwnProperty.call(options, "allowCustomLocalDev")) {
    return Boolean(options.allowCustomLocalDev);
  }

  if (config && Object.prototype.hasOwnProperty.call(config, "allowCustomLocalDev")) {
    return Boolean(config.allowCustomLocalDev);
  }

  return DEFAULT_BACKEND_POLICY.allowCustomLocalDev;
}

function isAllowedDomainHost(host, allowedSuffixes) {
  if (!Array.isArray(allowedSuffixes) || allowedSuffixes.length === 0) {
    return true;
  }

  for (const suffix of allowedSuffixes) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      return true;
    }
  }
  return false;
}

function isIpAddress(host) {
  return isIpv4Address(host) || isIpv6Address(host);
}

function isIpv4Address(host) {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return false;
  }

  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return false;
    }
  }
  return true;
}

function isIpv6Address(host) {
  if (!host.includes(":")) {
    return false;
  }

  if (!/^[0-9a-f:]+$/i.test(host)) {
    return false;
  }

  return true;
}

function normalizeHost(host) {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }

  return host;
}

function normalizeBaseUrl(value) {
  return sanitizeString(value, DEFAULT_MANAGED_BASE_URL).replace(/\/+$/, "");
}

function sanitizeString(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
