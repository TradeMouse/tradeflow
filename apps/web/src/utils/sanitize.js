/**
 * Web sanitizeString — trim-only contract (non-strings → "").
 * Named sibling: packages/core `trimToEmpty`.
 */
export function sanitizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}
