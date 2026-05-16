import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "tradeflow_mobile_backend_config_v1";

export const DEFAULT_BACKEND_CONFIG = Object.freeze({
  baseUrl: "http://localhost:4180",
  authToken: "dev-local-token",
  orgId: "org-demo"
});

export async function loadBackendConfig() {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_BACKEND_CONFIG };
    }

    const parsed = JSON.parse(raw);
    return {
      baseUrl: sanitizeString(parsed?.baseUrl, DEFAULT_BACKEND_CONFIG.baseUrl),
      authToken: sanitizeString(parsed?.authToken, DEFAULT_BACKEND_CONFIG.authToken),
      orgId: sanitizeString(parsed?.orgId, DEFAULT_BACKEND_CONFIG.orgId)
    };
  } catch {
    return { ...DEFAULT_BACKEND_CONFIG };
  }
}

export async function saveBackendConfig(config) {
  const payload = {
    baseUrl: sanitizeString(config?.baseUrl, DEFAULT_BACKEND_CONFIG.baseUrl),
    authToken: sanitizeString(config?.authToken, DEFAULT_BACKEND_CONFIG.authToken),
    orgId: sanitizeString(config?.orgId, DEFAULT_BACKEND_CONFIG.orgId)
  };

  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  return payload;
}

function sanitizeString(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
