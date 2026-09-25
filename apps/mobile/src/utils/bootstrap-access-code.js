import { sanitizeString } from "./sanitize.js";

const ACCESS_CODE_KEYS = ["accessCode", "inviteCode", "joinCode", "code", "token"];

export function parseBootstrapAccessCode(input) {
  const raw = sanitizeString(input, "").trim();
  if (!raw) {
    return "";
  }

  // Both extraction strategies below only make sense when the pasted input
  // actually embeds a link (an invite URL, optionally inside a sentence like
  // "Join here: https://..."). A bare, literal access code is never itself a
  // URL, so gate on the presence of a scheme separator before trying to
  // pull a `key=value` query pair out of it - otherwise a real code that
  // happens to contain "code=", "token=", etc. (e.g. "crew-token=99887766")
  // gets silently truncated to whatever follows the "=", discarding the
  // rest of the real code entirely.
  if (raw.includes("://")) {
    const embeddedQueryCode = extractAccessCodeFromText(raw);
    if (embeddedQueryCode) {
      return embeddedQueryCode;
    }

    const parsedUrlCode = extractAccessCodeFromUrl(raw);
    if (parsedUrlCode) {
      return parsedUrlCode;
    }
  }

  return raw;
}

function extractAccessCodeFromText(value) {
  const queryPattern = /(?:^|[?&#])(?:accessCode|inviteCode|joinCode|code|token)=([^&#]+)/i;
  const match = value.match(queryPattern);
  if (!match) {
    return "";
  }

  return decodeAccessCode(match[1]);
}

function extractAccessCodeFromUrl(value) {
  if (!value.includes("://")) {
    return "";
  }

  try {
    const parsed = new URL(value);
    for (const key of ACCESS_CODE_KEYS) {
      const candidate = decodeAccessCode(parsed.searchParams.get(key));
      if (candidate) {
        return candidate;
      }
    }

    const fragmentCode = extractAccessCodeFromText(parsed.hash.replace(/^#/, ""));
    if (fragmentCode) {
      return fragmentCode;
    }
  } catch {
    return "";
  }

  return "";
}

function decodeAccessCode(value) {
  const candidate = sanitizeString(value, "").trim();
  if (!candidate) {
    return "";
  }

  try {
    return decodeURIComponent(candidate.replace(/\+/g, " "));
  } catch {
    return candidate;
  }
}
