import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const ENCRYPTED_VALUE_PREFIX = "enc_v1:";

export function deriveEncryptionKeyForTest(secret) {
  if (typeof secret !== "string" || !secret.trim()) {
    return null;
  }

  return createHash("sha256").update(secret.trim(), "utf8").digest();
}

export function buildSensitiveFieldAadForTest({ orgId = "", jobId = "", fieldPath = "" } = {}) {
  return Buffer.from(`${orgId}\u0000${jobId}\u0000${fieldPath}`, "utf8");
}

// Same AAD-binding shape as the job store's AAD, but keyed by the SMS
// consent registry's own record identity (orgId + tokenHash) instead of
// (orgId + jobId). Kept as a distinct helper for readability at call sites.
export function buildConsentFieldAadForTest({ orgId = "", tokenHash = "", fieldPath = "" } = {}) {
  return Buffer.from(`${orgId}\u0000${tokenHash}\u0000${fieldPath}`, "utf8");
}

export function encryptSensitiveFieldForTest(value, secret, { aad } = {}) {
  if (typeof value !== "string" || value.length === 0) {
    return value;
  }

  const key = deriveEncryptionKeyForTest(secret);
  if (!key) {
    return value;
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (Buffer.isBuffer(aad) && aad.length > 0) {
    cipher.setAAD(aad);
  }
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, encrypted]).toString("base64");

  return `${ENCRYPTED_VALUE_PREFIX}${payload}`;
}

export function decryptSensitiveFieldForTest(value, secret, { aad } = {}) {
  if (typeof value !== "string" || !value.startsWith(ENCRYPTED_VALUE_PREFIX)) {
    return null;
  }

  const key = deriveEncryptionKeyForTest(secret);
  if (!key) {
    return null;
  }

  const payload = Buffer.from(value.slice(ENCRYPTED_VALUE_PREFIX.length), "base64");
  if (payload.length < 29) {
    return null;
  }

  const iv = payload.subarray(0, 12);
  const authTag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    if (Buffer.isBuffer(aad) && aad.length > 0) {
      decipher.setAAD(aad);
    }
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
