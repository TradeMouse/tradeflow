export function sanitizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}
