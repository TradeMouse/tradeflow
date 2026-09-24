import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Shared AES-256-GCM field-level encryption-at-rest codec.
//
// This module is deliberately storage-agnostic: it knows nothing about jobs
// or SMS-consent records. It was extracted from the job store's original
// encryption implementation (`FileBackedJobStore` in `server.js`) so that
// every store that needs field-level encryption-at-rest (the job store, the
// SMS-consent registry, and any future store) shares one audited
// implementation instead of re-deriving the same AES-256-GCM/AAD scheme with
// its own subtle differences.
export const ENCRYPTED_VALUE_PREFIX = "enc_v1:";
export const REDACTED_SENSITIVE_VALUE = "";

const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const MIN_PAYLOAD_LENGTH_BYTES = IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES + 1;

/**
 * Derives a 32-byte AES-256 key from an operator-provided secret string.
 * Returns null when no usable secret is configured, which callers treat as
 * "encryption disabled" (fields are stored/read as plaintext).
 */
export function readEncryptionKey(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  if (!normalized) {
    return null;
  }

  return createHash("sha256").update(normalized, "utf8").digest();
}

/**
 * Parses a comma/semicolon/newline-separated list of previous encryption
 * secrets into decrypt-only keys, for key-rotation reads.
 */
export function readEncryptionKeyRing(value) {
  if (typeof value !== "string") {
    return [];
  }

  const tokens = value.split(/[,\n;\r]+/).map((token) => token.trim()).filter(Boolean);
  const keys = [];

  for (const token of tokens) {
    const key = readEncryptionKey(token);
    if (key) {
      keys.push(key);
    }
  }

  return keys;
}

/**
 * Builds the ordered list of keys to attempt decryption with: the current
 * primary key first (if configured), then any distinct keys from the
 * rotation key ring.
 */
export function buildDecryptionKeys({ primaryKey, keyRing }) {
  if (!primaryKey) {
    return [];
  }

  const keys = [primaryKey];
  const fingerprints = new Set([primaryKey.toString("hex")]);

  if (!Array.isArray(keyRing)) {
    return keys;
  }

  for (const key of keyRing) {
    if (!Buffer.isBuffer(key)) {
      continue;
    }

    const fingerprint = key.toString("hex");
    if (fingerprints.has(fingerprint)) {
      continue;
    }

    fingerprints.add(fingerprint);
    keys.push(key);
  }

  return keys;
}

/**
 * Encrypts a plaintext field value with AES-256-GCM. Returns the value
 * unchanged when encryption is disabled (no key configured) or the value is
 * not a non-empty string, so callers can apply this unconditionally to every
 * sensitive field without a separate "is encryption on" branch.
 */
export function encryptSensitiveFieldValue(value, encryptionKey, { aad } = {}) {
  if (typeof value !== "string" || value.length === 0) {
    return value;
  }
  if (!encryptionKey) {
    return value;
  }

  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  if (Buffer.isBuffer(aad) && aad.length > 0) {
    cipher.setAAD(aad);
  }
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, encrypted]).toString("base64");
  return `${ENCRYPTED_VALUE_PREFIX}${payload}`;
}

/**
 * Decrypts a field value that may be plaintext (legacy, pre-encryption data)
 * or an `enc_v1:`-prefixed ciphertext payload.
 *
 * Return shape:
 * - `value`: the plaintext to use at runtime (redacted to `""` if ciphertext
 *   exists but cannot be decrypted with any configured key).
 * - `needsEncryptionRewrite`: true when the on-disk representation should be
 *   re-written on the next durable write -- either because it's legacy
 *   plaintext and a key is now configured, or because it was decrypted with
 *   a non-primary key from the rotation ring.
 * - `encryptedSourceValue`: the original ciphertext, preserved so a
 *   currently-undecryptable value is never silently replaced with an empty
 *   string on the next write (avoids permanent data loss while a key is
 *   temporarily unavailable).
 */
export function decryptSensitiveFieldValue(value, { encryptionKey, decryptionKeys, aad }) {
  if (typeof value !== "string" || value.length === 0) {
    return {
      value,
      needsEncryptionRewrite: false,
      encryptedSourceValue: null
    };
  }

  if (!value.startsWith(ENCRYPTED_VALUE_PREFIX)) {
    return {
      value,
      needsEncryptionRewrite: Boolean(encryptionKey && value.length > 0),
      encryptedSourceValue: null
    };
  }

  const keys = Array.isArray(decryptionKeys) ? decryptionKeys : [];
  if (keys.length === 0) {
    return {
      value: REDACTED_SENSITIVE_VALUE,
      needsEncryptionRewrite: false,
      encryptedSourceValue: value
    };
  }

  const encoded = value.slice(ENCRYPTED_VALUE_PREFIX.length);
  const payload = Buffer.from(encoded, "base64");
  if (payload.length < MIN_PAYLOAD_LENGTH_BYTES) {
    return {
      value: REDACTED_SENSITIVE_VALUE,
      needsEncryptionRewrite: false,
      encryptedSourceValue: value
    };
  }

  const iv = payload.subarray(0, IV_LENGTH_BYTES);
  const authTag = payload.subarray(IV_LENGTH_BYTES, IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  const encrypted = payload.subarray(IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);

  for (const key of keys) {
    try {
      const decrypted = tryDecryptSensitiveFieldPayload({ key, iv, authTag, encrypted, aad });
      const usedLegacyDecryption = decrypted === null;
      // Retry without AAD before giving up on this key: ciphertext sealed
      // before an AAD binding existed for this field would otherwise be
      // permanently stranded once AAD verification is introduced/changed.
      const resolved = decrypted ?? tryDecryptSensitiveFieldPayload({ key, iv, authTag, encrypted });
      if (resolved === null) {
        continue;
      }

      const decryptedWithPrimary = Boolean(encryptionKey && Buffer.isBuffer(key) && key.equals(encryptionKey));
      return {
        value: resolved,
        needsEncryptionRewrite: Boolean(encryptionKey && (!decryptedWithPrimary || usedLegacyDecryption)),
        encryptedSourceValue: null
      };
    } catch {
      // Continue trying remaining keys.
    }
  }

  return {
    value: REDACTED_SENSITIVE_VALUE,
    needsEncryptionRewrite: false,
    encryptedSourceValue: value
  };
}

function tryDecryptSensitiveFieldPayload({ key, iv, authTag, encrypted, aad }) {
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
