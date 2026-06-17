import { sanitizeString } from "./sanitize.js";

const ACCESS_CODE_KEYS = ["accessCode", "inviteCode", "joinCode", "code", "token"];

export function parseBootstrapAccessCode(input) {
  const raw = sanitizeString(input, "").trim();
  if (!raw) {
    return "";
  }

  const embeddedQueryCode = extractAccessCodeFromText(raw);
  if (embeddedQueryCode) {
    return embeddedQueryCode;
  }

  const parsedUrlCode = extractAccessCodeFromUrl(raw);
  if (parsedUrlCode) {
    return parsedUrlCode;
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
