import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import {
  DEFAULT_BACKEND_POLICY,
  DEPLOYMENT_PROFILE_MANAGED,
  normalizeBackendProfileConfig,
  resolveManagedBackendConfig
} from "./backend-config-policy";
import { sanitizeString } from "../utils/sanitize.js";
import { normalizeSessionAuth } from "../utils/session-auth.js";

const STORAGE_KEY = "tradeflow_mobile_backend_config_v1";
const EXPO_MANAGED_BASE_URL = sanitizeString(process.env.EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL, "");
const DEFAULT_RUNTIME_MANAGED_BASE_URL = EXPO_MANAGED_BASE_URL || (
  Platform.OS === "android"
    ? "http://10.0.2.2:4180"
    : DEFAULT_BACKEND_POLICY.managedBaseUrl
);
const DEFAULT_RUNTIME_POLICY = {
  ...DEFAULT_BACKEND_POLICY,
  managedBaseUrl: DEFAULT_RUNTIME_MANAGED_BASE_URL
};
const MANAGED_DEFAULTS = resolveManagedBackendConfig(DEFAULT_RUNTIME_POLICY);
const ANDROID_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export const DEFAULT_BACKEND_CONFIG = Object.freeze({
  deploymentProfile: DEPLOYMENT_PROFILE_MANAGED,
  baseUrl: MANAGED_DEFAULTS.baseUrl,
  orgId: MANAGED_DEFAULTS.orgId,
  customBaseUrl: MANAGED_DEFAULTS.baseUrl,
  customOrgId: MANAGED_DEFAULTS.orgId,
  allowCustomLocalDev: DEFAULT_BACKEND_POLICY.allowCustomLocalDev,
  defaultLaborRate: null,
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
    allowCustomLocalDev: resolveAllowCustomLocalDev(value),
    policy: DEFAULT_RUNTIME_POLICY
  });

  return {
    ...profileConfig,
    baseUrl: resolveRuntimeBaseUrl(profileConfig.baseUrl, MANAGED_DEFAULTS.baseUrl),
    customBaseUrl: resolveRuntimeBaseUrl(profileConfig.customBaseUrl, MANAGED_DEFAULTS.baseUrl),
    defaultLaborRate: normalizeLaborRate(value?.defaultLaborRate),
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

function resolveRuntimeBaseUrl(value, fallback) {
  const normalized = sanitizeString(value, fallback).replace(/\/+$/, "");
  if (Platform.OS !== "android") {
    return normalized;
  }

  try {
    const parsed = new URL(normalized);
    const host = sanitizeString(parsed.hostname, "").toLowerCase();
    if (!ANDROID_LOOPBACK_HOSTS.has(host)) {
      return normalized;
    }

    parsed.hostname = "10.0.2.2";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return normalized;
  }
}

function normalizeLaborRate(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return null;
  }

  return Math.round(number * 100) / 100;
}
