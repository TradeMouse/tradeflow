import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "tradeflow_mobile_backend_config_v1";

export const DEFAULT_BACKEND_CONFIG = Object.freeze({
  baseUrl: "http://localhost:4180",
  authToken: "dev-local-token",
  orgId: "org-demo",
  sessionAuth: null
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
      orgId: sanitizeString(parsed?.orgId, DEFAULT_BACKEND_CONFIG.orgId),
      sessionAuth: normalizeSessionAuth(parsed?.sessionAuth)
    };
  } catch {
    return { ...DEFAULT_BACKEND_CONFIG };
  }
}

export async function saveBackendConfig(config) {
  const payload = {
    baseUrl: sanitizeString(config?.baseUrl, DEFAULT_BACKEND_CONFIG.baseUrl),
    authToken: sanitizeString(config?.authToken, DEFAULT_BACKEND_CONFIG.authToken),
    orgId: sanitizeString(config?.orgId, DEFAULT_BACKEND_CONFIG.orgId),
    sessionAuth: normalizeSessionAuth(config?.sessionAuth)
  };

  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  return payload;
}

export function resolveAuthToken(config) {
  const sessionToken = sanitizeString(config?.sessionAuth?.accessToken, "");
  if (sessionToken) {
    return sessionToken;
  }

  return sanitizeString(config?.authToken, DEFAULT_BACKEND_CONFIG.authToken);
}

function normalizeSessionAuth(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const accessToken = sanitizeString(value.accessToken, "");
  if (!accessToken) {
    return null;
  }

  const normalized = {
    accessToken
  };

  const refreshToken = sanitizeString(value.refreshToken, "");
  if (refreshToken) {
    normalized.refreshToken = refreshToken;
  }

  const expiresAt = sanitizeString(value.expiresAt, "");
  if (expiresAt) {
    normalized.expiresAt = expiresAt;
  }

  const issuedAt = sanitizeString(value.issuedAt, "");
  if (issuedAt) {
    normalized.issuedAt = issuedAt;
  }

  const subject = sanitizeString(value.subject, "");
  if (subject) {
    normalized.subject = subject;
  }

  const tokenType = sanitizeString(value.tokenType, "");
  if (tokenType) {
    normalized.tokenType = tokenType;
  }

  return normalized;
}

function sanitizeString(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
