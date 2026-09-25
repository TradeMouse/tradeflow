/**
 * Shared string-sanitizer contracts used across web, mobile, and backend.
 *
 * Historically each surface shipped a same-named `sanitizeString` with a
 * different signature. Prefer the explicit names below at new call sites;
 * the per-app wrappers keep existing import paths working.
 */

/** Web-style: trim strings, otherwise "". */
export function trimToEmpty(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Mobile-style: trim strings; non-strings and blank strings become fallback.
 */
export function stringOrFallback(value, fallback = "") {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * Backend-style: trim + optional max length. Non-string/non-finite-number → null.
 */
export function truncateToLength(value, maxLength) {
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? maxLength : 0;

  if (typeof value === "string") {
    const trimmed = value.trim();
    return limit > 0 ? trimmed.slice(0, limit) : trimmed;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const asString = String(value);
    return limit > 0 ? asString.slice(0, limit) : asString;
  }

  return null;
}
