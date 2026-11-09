/**
 * SaaS packaging. List prices are display constants; Stripe Price IDs come from
 * env (see resolveStripePriceId). Seat, SMS, and voice-estimate allowances here
 * are the entitlement source of truth.
 *
 * Free: FREE_VOICE_ESTIMATES_PER_MONTH successful voice estimates per UTC month.
 * Pro (solo): $29/month, or $288/year ($24/month). Unlimited voice estimates.
 * A first Pro Checkout includes PRO_TRIAL_DAYS when Stripe is configured.
 * Crew is not a plan. Pricing copy may say it is coming soon.
 */

/** Monthly voice estimates included on Free. Change this constant to retune the cap. */
export const FREE_VOICE_ESTIMATES_PER_MONTH = 3;

/** Stripe Checkout trial on the first Pro subscription. */
export const PRO_TRIAL_DAYS = 14;

export const PRO_MONTHLY_CENTS = 2900;
export const PRO_ANNUAL_CENTS = 28800;

export const BILLING_STATUSES = Object.freeze([
  "free",
  "incomplete",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid"
]);

export const PLAN_IDS = Object.freeze(["free", "pro"]);

export const PAST_DUE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export const SMS_OVERAGE_UNIT_AMOUNT_CENTS = 2; // $0.02

export const PLAN_CATALOG = Object.freeze({
  free: Object.freeze({
    planId: "free",
    displayName: "Free",
    seatLimit: 1,
    smsIncludedMonthly: 100,
    voiceEstimatesIncludedMonthly: FREE_VOICE_ESTIMATES_PER_MONTH,
    unlimitedVoiceEstimates: false,
    depositsEntitled: true,
    listPriceMonthlyCents: 0,
    listPriceAnnualCents: 0,
    trialDays: 0
  }),
  pro: Object.freeze({
    planId: "pro",
    displayName: "Pro",
    seatLimit: 1,
    smsIncludedMonthly: 400,
    voiceEstimatesIncludedMonthly: null,
    unlimitedVoiceEstimates: true,
    depositsEntitled: true,
    listPriceMonthlyCents: PRO_MONTHLY_CENTS,
    listPriceAnnualCents: PRO_ANNUAL_CENTS,
    trialDays: PRO_TRIAL_DAYS
  })
});

/**
 * Map stored and requested ids onto the current catalog.
 * `starter` is the previous paid plan. It is not sold; entitlements follow Pro
 * so an in-flight Starter subscription is not capped like Free.
 * Unknown ids use `fallback` (`free` for reads, `""` when the caller must reject).
 */
export function canonicalizePlanId(planId, { fallback = "free" } = {}) {
  const key = String(planId || "").trim().toLowerCase();
  if (!key) {
    return fallback;
  }
  if (key === "starter" || key === "pro") {
    return "pro";
  }
  if (key === "free") {
    return "free";
  }
  return fallback;
}

export function isPurchasablePlanId(planId) {
  return canonicalizePlanId(planId, { fallback: "" }) === "pro";
}

export function resolvePlanCatalogEntry(planId) {
  const key = canonicalizePlanId(planId, { fallback: "free" });
  return PLAN_CATALOG[key] || PLAN_CATALOG.free;
}

export function checkoutTrialDays({ planId, hasSubscription = false } = {}) {
  if (hasSubscription) {
    return 0;
  }
  if (!isPurchasablePlanId(planId)) {
    return 0;
  }
  return PRO_TRIAL_DAYS;
}

export function resolveStripePriceId(planId, interval = "month", env = process.env) {
  const plan = canonicalizePlanId(planId, { fallback: "" });
  if (plan !== "pro") {
    return "";
  }

  const billingInterval = String(interval || "month").trim().toLowerCase() === "year"
    ? "year"
    : "month";
  const envKey = billingInterval === "year"
    ? "TRADEFLOW_STRIPE_PRICE_PRO_ANNUAL"
    : "TRADEFLOW_STRIPE_PRICE_PRO_MONTHLY";
  return String(env[envKey] || "").trim();
}

/**
 * Previous Starter Price IDs, if still present in the environment.
 * Checkout does not use them. Subscription webhooks may, so an old subscription
 * keeps Pro entitlements until it is moved onto the new prices.
 */
export function legacyStarterStripePriceIds(env = process.env) {
  return [
    env.TRADEFLOW_STRIPE_PRICE_STARTER_MONTHLY,
    env.TRADEFLOW_STRIPE_PRICE_STARTER_ANNUAL
  ].map((value) => String(value || "").trim()).filter(Boolean);
}

export function resolveSmsMeteredPriceId(env = process.env) {
  return String(env.TRADEFLOW_STRIPE_PRICE_SMS_METERED || "").trim();
}

export function publicPricingPayload() {
  const free = PLAN_CATALOG.free;
  const pro = PLAN_CATALOG.pro;
  return {
    currency: "USD",
    overagePerSmsCents: SMS_OVERAGE_UNIT_AMOUNT_CENTS,
    freeVoiceEstimatesPerMonth: FREE_VOICE_ESTIMATES_PER_MONTH,
    proTrialDays: PRO_TRIAL_DAYS,
    plans: [
      {
        planId: free.planId,
        displayName: free.displayName,
        monthlyCents: free.listPriceMonthlyCents,
        annualCents: free.listPriceAnnualCents,
        seatLimit: free.seatLimit,
        smsIncludedMonthly: free.smsIncludedMonthly,
        voiceEstimatesIncludedMonthly: free.voiceEstimatesIncludedMonthly,
        unlimitedVoiceEstimates: false,
        trialDays: 0
      },
      {
        planId: pro.planId,
        displayName: pro.displayName,
        monthlyCents: pro.listPriceMonthlyCents,
        annualCents: pro.listPriceAnnualCents,
        seatLimit: pro.seatLimit,
        smsIncludedMonthly: pro.smsIncludedMonthly,
        voiceEstimatesIncludedMonthly: null,
        unlimitedVoiceEstimates: true,
        trialDays: pro.trialDays
      }
    ],
    comingSoon: [
      {
        planId: "crew",
        displayName: "Crew",
        status: "coming_soon",
        summary: "Team plan for extra people. Planned around $49-79/month, or $10-15 per extra user. Not for sale."
      }
    ],
    notes: [
      `Free includes ${FREE_VOICE_ESTIMATES_PER_MONTH} voice estimates per month`,
      `Pro is $${PRO_MONTHLY_CENTS / 100}/month, or $${PRO_ANNUAL_CENTS / 100}/year ($${PRO_ANNUAL_CENTS / 12 / 100}/month), with unlimited voice estimates`,
      `New Pro subscriptions include a ${PRO_TRIAL_DAYS}-day trial when Stripe Checkout is configured`,
      "Pro is a solo workspace. Crew, for extra people, is coming soon",
      "Billed per organization workspace",
      "SMS overage auto-metered at $0.02 per message",
      "Free is an explicit plan and stays free until you start Pro. A workspace with no billing record is not on Free."
    ]
  };
}
