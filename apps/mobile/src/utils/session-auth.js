import { sanitizeString } from "./sanitize.js";

export const SESSION_AUTH_FIELDS = Object.freeze([
  "accessToken",
  "refreshToken",
  "expiresAt",
  "issuedAt",
  "subject",
  "tokenType"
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

  return normalized;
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
