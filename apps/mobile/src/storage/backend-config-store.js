import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DEFAULT_BACKEND_POLICY,
  DEPLOYMENT_PROFILE_MANAGED,
  normalizeBackendProfileConfig,
  resolveManagedBackendConfig
} from "./backend-config-policy";
import { sanitizeString } from "../utils/sanitize.js";
import { normalizeSessionAuth } from "../utils/session-auth.js";

const STORAGE_KEY = "tradeflow_mobile_backend_config_v1";
const MANAGED_DEFAULTS = resolveManagedBackendConfig(DEFAULT_BACKEND_POLICY);

export const DEFAULT_BACKEND_CONFIG = Object.freeze({
  deploymentProfile: DEPLOYMENT_PROFILE_MANAGED,
  baseUrl: MANAGED_DEFAULTS.baseUrl,
  orgId: MANAGED_DEFAULTS.orgId,
  customBaseUrl: MANAGED_DEFAULTS.baseUrl,
  customOrgId: MANAGED_DEFAULTS.orgId,
  allowCustomLocalDev: DEFAULT_BACKEND_POLICY.allowCustomLocalDev,
  authToken: "",
  sessionAuth: null
});

export async function loadBackendConfig() {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_BACKEND_CONFIG };
    }

    const parsed = JSON.parse(raw);
    return normalizeBackendConfig(parsed);
  } catch {
    return { ...DEFAULT_BACKEND_CONFIG };
  }
}

export async function saveBackendConfig(config) {
  const payload = normalizeBackendConfig(config);

  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  return payload;
}

export function resolveAuthToken(config) {
  const sessionToken = sanitizeString(config?.sessionAuth?.accessToken, "");
  if (sessionToken) {
    return sessionToken;
  }

  return sanitizeString(config?.authToken, "");
}

function normalizeBackendConfig(value) {
  const profileConfig = normalizeBackendProfileConfig(value, {
    allowCustomLocalDev: resolveAllowCustomLocalDev(value)
  });

  return {
    ...profileConfig,
    authToken: sanitizeString(value?.authToken, DEFAULT_BACKEND_CONFIG.authToken),
    sessionAuth: normalizeSessionAuth(value?.sessionAuth)
  };
}

function resolveAllowCustomLocalDev(value) {
  if (value && Object.prototype.hasOwnProperty.call(value, "allowCustomLocalDev")) {
    return Boolean(value.allowCustomLocalDev);
  }

  return DEFAULT_BACKEND_CONFIG.allowCustomLocalDev;
}

