import {
  PAST_DUE_GRACE_MS,
  PLAN_CATALOG,
  resolvePlanCatalogEntry
} from "./plans.js";
import { voiceEstimateUsageSnapshot } from "./voice-estimates.js";

const ENTITLED_STATUSES = new Set(["free", "trialing", "active"]);

/**
 * Soft entitlement gate for send / providers / deposit.
 * past_due remains entitled for PAST_DUE_GRACE_MS from pastDueSince (or updatedAt fallback).
 */
export function evaluateEntitlement(billingRecord, { now = () => new Date() } = {}) {
  if (!billingRecord || typeof billingRecord !== "object") {
    return freeDefaultEntitlement({}, { now });
  }
  const record = billingRecord;
  const billingStatus = normalizeBillingStatus(record.billingStatus);
  if (!billingStatus) {
    return freeDefaultEntitlement(record, { now });
  }
  const plan = resolvePlanCatalogEntry(record.planId);
  const nowMs = toMs(now());

  let entitled = ENTITLED_STATUSES.has(billingStatus);
  let graceActive = false;
  let graceEndsAt = "";

  if (billingStatus === "past_due") {
    const pastDueSinceMs = toMs(record.pastDueSince || record.updatedAt || null);
    if (Number.isFinite(pastDueSinceMs)) {
      const endsAtMs = pastDueSinceMs + PAST_DUE_GRACE_MS;
      graceEndsAt = new Date(endsAtMs).toISOString();
      if (nowMs <= endsAtMs) {
        entitled = true;
        graceActive = true;
      }
    } else {
      // Missing timestamp: fail open for the grace window once, then treat as blocked
      // only after an explicit pastDueSince is set by webhooks.
      entitled = true;
      graceActive = true;
    }
  }

  const smsIncludedMonthly = Number.isFinite(Number(record.smsIncludedMonthly))
    ? Number(record.smsIncludedMonthly)
    : plan.smsIncludedMonthly;
  const smsUsedPeriod = Number.isFinite(Number(record.smsUsedPeriod))
    ? Math.max(0, Number(record.smsUsedPeriod))
    : 0;
  const smsOverageUnits = Math.max(0, smsUsedPeriod - smsIncludedMonthly);
  const voiceNow = Number.isFinite(nowMs) ? new Date(nowMs) : new Date();
  const voice = voiceEstimateUsageSnapshot(record, plan, { now: voiceNow });

  return {
    entitled,
    graceActive,
    graceEndsAt,
    billingStatus,
    planId: plan.planId,
    planDisplayName: plan.displayName,
    seatLimit: Number.isFinite(Number(record.seatLimit)) ? Number(record.seatLimit) : plan.seatLimit,
    smsIncludedMonthly,
    smsUsedPeriod,
    smsOverageUnits,
    voiceEstimatesUnlimited: voice.unlimited,
    voiceEstimatesIncludedMonthly: voice.limit,
    voiceEstimatesUsedPeriod: voice.used,
    voiceEstimatesRemaining: voice.remaining,
    voiceEstimatePeriodStart: voice.periodStart,
    depositsEntitled: entitled && plan.depositsEntitled !== false,
    reason: entitled
      ? (graceActive ? "past_due_grace" : "ok")
      : billingGateReason(billingStatus)
  };
}

export function billingGateDeniedPayload(entitlement, feature = "feature") {
  const status = entitlement?.billingStatus || "unknown";
  return {
    error: buildGateCopy(feature, status, entitlement),
    code: "billing_entitlement_denied",
    billing: {
      billingStatus: status,
      planId: entitlement?.planId || "free",
      planDisplayName: entitlement?.planDisplayName || PLAN_CATALOG.free.displayName,
      reason: entitlement?.reason || "not_entitled",
      graceEndsAt: entitlement?.graceEndsAt || "",
      manageBillingHint: "Open Workspace → Plan & billing to update payment or choose a plan."
    }
  };
}

export function buildGateCopy(feature, billingStatus, entitlement) {
  const featureLabel = featureLabelFor(feature);
  if (billingStatus === "past_due") {
    const graceHint = entitlement?.graceEndsAt
      ? ` Grace ended ${entitlement.graceEndsAt.slice(0, 10)}.`
      : "";
    return `${featureLabel} is paused because payment is past due.${graceHint} Update billing to continue.`;
  }
  if (billingStatus === "canceled" || billingStatus === "unpaid") {
    return `${featureLabel} requires an active Tradeflow plan. Choose Pro in Plan & billing.`;
  }
  if (billingStatus === "incomplete") {
    return `${featureLabel} is unavailable until checkout completes. Finish signup in Plan & billing.`;
  }
  return `${featureLabel} is unavailable on the current billing status (${billingStatus}).`;
}

function featureLabelFor(feature) {
  switch (String(feature || "").toLowerCase()) {
    case "send":
      return "Sending estimates";
    case "providers":
      return "Voice transcription";
    case "deposit":
      return "Collecting deposits";
    default:
      return "This action";
  }
}

function billingGateReason(status) {
  switch (status) {
    case "past_due":
      return "past_due_grace_expired";
    case "canceled":
      return "canceled";
    case "unpaid":
      return "unpaid";
    case "incomplete":
      return "incomplete";
    default:
      return "not_entitled";
  }
}

/**
 * Test shops often have jobs and no billing row. That is Free: entitled,
 * one seat, the Free SMS allotment, and the monthly voice-estimate cap.
 * A stored row with a blank status is treated the same way. Usage on the
 * record, when present, still counts toward the cap.
 */
function freeDefaultEntitlement(record = {}, { now = () => new Date() } = {}) {
  const plan = PLAN_CATALOG.free;
  const nowMs = toMs(now());
  const voiceNow = Number.isFinite(nowMs) ? new Date(nowMs) : new Date();
  const voice = voiceEstimateUsageSnapshot(record, plan, { now: voiceNow });
  const smsIncludedMonthly = plan.smsIncludedMonthly;
  const smsUsedPeriod = Math.max(0, Number(record?.smsUsedPeriod) || 0);

  return {
    entitled: true,
    graceActive: false,
    graceEndsAt: "",
    billingStatus: "free",
    planId: plan.planId,
    planDisplayName: plan.displayName,
    seatLimit: plan.seatLimit,
    smsIncludedMonthly,
    smsUsedPeriod,
    smsOverageUnits: Math.max(0, smsUsedPeriod - smsIncludedMonthly),
    voiceEstimatesUnlimited: false,
    voiceEstimatesIncludedMonthly: voice.limit,
    voiceEstimatesUsedPeriod: voice.used,
    voiceEstimatesRemaining: voice.remaining,
    voiceEstimatePeriodStart: voice.periodStart,
    depositsEntitled: plan.depositsEntitled !== false,
    reason: "ok"
  };
}

function normalizeBillingStatus(value) {
  return String(value || "").trim().toLowerCase();
}

function toMs(value) {
  if (value instanceof Date) {
    return value.getTime();
  }
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : NaN;
}
