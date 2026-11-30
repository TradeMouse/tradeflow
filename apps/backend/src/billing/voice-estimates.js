import { resolvePlanCatalogEntry } from "./plans.js";

/**
 * UTC calendar month for the free-tier voice-estimate cap.
 * Free workspaces have no Stripe billing period, so the allowance resets on
 * the first of the month in UTC rather than on an invoice.
 */
export function voiceEstimatePeriodStartIso(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const safe = Number.isFinite(date.getTime()) ? date : new Date();
  return new Date(Date.UTC(safe.getUTCFullYear(), safe.getUTCMonth(), 1)).toISOString();
}

export function voiceEstimateUsageSnapshot(record = {}, plan = null, { now = new Date() } = {}) {
  const resolved = plan || resolvePlanCatalogEntry(record?.planId);
  const unlimited = resolved.unlimitedVoiceEstimates === true;
  const limit = unlimited ? null : Number(resolved.voiceEstimatesIncludedMonthly);
  const periodStart = voiceEstimatePeriodStartIso(now instanceof Date ? now : new Date(now));
  const storedStart = String(record?.voiceEstimatePeriodStart || "");
  const samePeriod = storedStart === periodStart;
  const used = samePeriod ? Math.max(0, Number(record?.voiceEstimatesUsedPeriod) || 0) : 0;
  const remaining = unlimited || !Number.isFinite(limit) ? null : Math.max(0, limit - used);
  const allowed = unlimited || (Number.isFinite(limit) && used < limit);

  return {
    unlimited,
    limit: Number.isFinite(limit) ? limit : null,
    used,
    remaining,
    periodStart,
    allowed
  };
}

export function voiceEstimateLimitDeniedPayload(snapshot, plan) {
  const limit = Number(snapshot?.limit) || 0;
  const used = Number(snapshot?.used) || 0;
  return {
    error: `Free includes ${limit} voice estimates per month. You've used ${used}. Upgrade to Pro for unlimited voice estimates.`,
    code: "voice_estimate_limit_reached",
    billing: {
      planId: plan?.planId || "free",
      planDisplayName: plan?.displayName || "Free",
      voiceEstimatesUsedPeriod: used,
      voiceEstimatesIncludedMonthly: limit,
      voiceEstimatesRemaining: 0,
      voiceEstimatePeriodStart: snapshot?.periodStart || "",
      manageBillingHint: "Open Workspace → Plan & billing to start a Pro trial."
    }
  };
}
