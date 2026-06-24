import { isPlaceholderCustomerName } from "./job-editing.js";
import { sanitizeString } from "../utils/sanitize.js";

const DEFAULT_HISTORY_LIMIT = 5;

export function buildCustomerHistoryEntries(jobs, currentJob, limit = DEFAULT_HISTORY_LIMIT) {
  const jobList = Array.isArray(jobs) ? jobs : [];
  const currentIdentity = buildCustomerIdentity(currentJob?.customer);

  if (!hasAnyIdentity(currentIdentity)) {
    return [];
  }

  return jobList
    .map((job) => {
      if (!job || job.id === currentJob?.id) {
        return null;
      }

      const candidateIdentity = buildCustomerIdentity(job.customer);
      const match = classifyCustomerMatch(currentIdentity, candidateIdentity);
      if (!match) {
        return null;
      }

      return {
        job,
        matchLabel: match.label,
        matchScore: match.score,
        createdAtMs: parseHistoryDate(job.createdAt)
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      if (right.matchScore !== left.matchScore) {
        return right.matchScore - left.matchScore;
      }

      if (right.createdAtMs !== left.createdAtMs) {
        return right.createdAtMs - left.createdAtMs;
      }

      return String(left.job?.id || "").localeCompare(String(right.job?.id || ""));
    })
    .slice(0, Math.max(0, Number(limit) || DEFAULT_HISTORY_LIMIT));
}

function buildCustomerIdentity(customer) {
  const rawName = sanitizeString(customer?.name, "");
  const hasRealName = rawName && !isPlaceholderCustomerName(rawName);

  return {
    name: hasRealName ? normalizeHistoryToken(rawName) : "",
    phone: normalizePhone(customer?.phone),
    email: normalizeEmail(customer?.email),
    address: normalizeHistoryToken(customer?.address)
  };
}

function classifyCustomerMatch(currentIdentity, candidateIdentity) {
  if (currentIdentity.phone && candidateIdentity.phone && currentIdentity.phone === candidateIdentity.phone) {
    return { label: "Matched by phone", score: 40 };
  }

  if (currentIdentity.email && candidateIdentity.email && currentIdentity.email === candidateIdentity.email) {
    return { label: "Matched by email", score: 30 };
  }

  if (currentIdentity.address && candidateIdentity.address && currentIdentity.address === candidateIdentity.address) {
    return { label: "Matched by address", score: 20 };
  }

  if (currentIdentity.name && candidateIdentity.name && currentIdentity.name === candidateIdentity.name) {
    return { label: "Matched by name", score: 10 };
  }

  return null;
}

function hasAnyIdentity(identity) {
  return Boolean(identity && (identity.phone || identity.email || identity.address || identity.name));
}

function normalizeHistoryToken(value) {
  return sanitizeString(value, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePhone(value) {
  const digits = sanitizeString(value, "").replace(/\D+/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return digits.slice(1);
  }

  return digits;
}

function normalizeEmail(value) {
  return sanitizeString(value, "").toLowerCase().trim();
}

function parseHistoryDate(value) {
  const timestamp = new Date(sanitizeString(value, "") || 0).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}
