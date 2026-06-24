import { sanitizeString } from "../utils/sanitize.js";

const VENDOR_LOOKUP_BASE_URL = "https://www.google.com/search";

export function buildVendorPricingLookupQuery({ tradeType, lineItemDescription } = {}) {
  const parts = [
    sanitizeString(lineItemDescription, ""),
    sanitizeString(tradeType, "")
  ]
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return "supplier pricing";
  }

  return `${parts.join(" ")} supplier pricing`;
}

export function buildVendorPricingLookupUrl(context = {}) {
  const query = buildVendorPricingLookupQuery(context);
  return `${VENDOR_LOOKUP_BASE_URL}?q=${encodeURIComponent(query)}`;
}
