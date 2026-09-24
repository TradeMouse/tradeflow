/**
 * Mobile sanitizeString — fallback-on-non-string / blank contract.
 * Named sibling: packages/core `stringOrFallback`.
 */
export function sanitizeString(value, fallback = "") {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
