const DEFAULT_BASE_URL = "http://localhost:4180";
const DEFAULT_AUTH_TOKEN = "dev-local-token";
const DEFAULT_ORG_ID = "org-demo";

export function resolveRepositoryConfig(rawConfig = globalThis.tradeflowConfig?.repository || {}) {
  return {
    mode: sanitizeString(rawConfig.mode).toLowerCase(),
    useHttpRepository: typeof rawConfig.useHttpRepository === "boolean"
      ? rawConfig.useHttpRepository
      : null,
    baseUrl: sanitizeString(rawConfig.baseUrl) || DEFAULT_BASE_URL,
    authToken: sanitizeString(rawConfig.authToken) || DEFAULT_AUTH_TOKEN,
    orgId: sanitizeString(rawConfig.orgId) || DEFAULT_ORG_ID
  };
}

export function shouldUseHttpRepository(repositoryConfig = {}) {
  const mode = sanitizeString(repositoryConfig.mode).toLowerCase();

  if (mode === "browser" || mode === "local") {
    return false;
  }

  if (mode === "http") {
    return true;
  }

  if (repositoryConfig.useHttpRepository === false) {
    return false;
  }

  if (repositoryConfig.useHttpRepository === true) {
    return true;
  }

  return true;
}

function sanitizeString(value) {
  if (typeof value !== "string") {
    return "";
  }

  return value.trim();
}
