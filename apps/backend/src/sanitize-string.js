/**
 * Backend string sanitizer: trim + length-cap.
 *
 * Returns null for non-string / non-finite-number input so callers can
 * distinguish "missing" from "empty after trim". This is intentionally
 * different from the web (1-arg trim→"") and mobile (fallback) helpers —
 * see packages/core/src/sanitize.js for the shared naming/contracts.
 */
export function sanitizeString(value, maxLength) {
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
