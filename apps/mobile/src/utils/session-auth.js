import { sanitizeString } from "./sanitize.js";

export const SESSION_AUTH_FIELDS = Object.freeze([
  "accessToken",
  "refreshToken",
  "expiresAt",
  "issuedAt",
  "subject",
  "tokenType",
  "orgId",
  "userId",
  "refreshExpiresAt"
]);

export function normalizeSessionAuth(value) {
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

  for (const field of SESSION_AUTH_FIELDS.slice(1)) {
    const fieldValue = sanitizeString(value[field], "");
    if (fieldValue) {
      normalized[field] = fieldValue;
    }
  }

  // Session payloads may nest workspace identity under session/sessionAuth aliases.
  if (!normalized.orgId) {
    const nestedOrgId = sanitizeString(value?.session?.orgId || value?.org?.id, "");
    if (nestedOrgId) {
      normalized.orgId = nestedOrgId;
    }
  }
  if (!normalized.userId) {
    const nestedUserId = sanitizeString(value?.session?.userId || value?.userId, "");
    if (nestedUserId) {
      normalized.userId = nestedUserId;
    }
  }

  return normalized;
}

/** Prefer the workspace bound to the live session over the managed default org id. */
export function resolveSessionOrgId(sessionAuth, fallbackOrgId = "") {
  return sanitizeString(sessionAuth?.orgId, "") || sanitizeString(fallbackOrgId, "");
}

export function resolveSessionToken(sessionAuth) {
  return sanitizeString(sessionAuth?.accessToken, "");
}

export function sessionAuthEquals(left, right) {
  const leftSession = normalizeSessionAuth(left);
  const rightSession = normalizeSessionAuth(right);

  if (!leftSession && !rightSession) {
    return true;
  }
  if (!leftSession || !rightSession) {
    return false;
  }

  for (const field of SESSION_AUTH_FIELDS) {
    if (sanitizeString(leftSession[field], "") !== sanitizeString(rightSession[field], "")) {
      return false;
    }
  }

  return true;
}
