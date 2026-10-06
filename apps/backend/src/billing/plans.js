/**
 * Confirmed SaaS packaging (2026-10-05). List prices are Stripe Price IDs via env;
 * seat/SMS allotments and overage rate are source-of-truth here for entitlement logic.
 */

export const BILLING_STATUSES = Object.freeze([
  "free",
  "incomplete",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid"
]);

export const PLAN_IDS = Object.freeze(["free", "starter", "pro"]);

export const PAST_DUE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export const SMS_OVERAGE_UNIT_AMOUNT_CENTS = 2; // $0.02

export const PLAN_CATALOG = Object.freeze({
  free: Object.freeze({
    planId: "free",
    displayName: "Pilot",
    seatLimit: 2,
    smsIncludedMonthly: 100,
    depositsEntitled: true,
    listPriceMonthlyCents: 0,
    listPriceAnnualCents: 0
  }),
  starter: Object.freeze({
    planId: "starter",
    displayName: "Starter",
    seatLimit: 2,
    smsIncludedMonthly: 100,
    depositsEntitled: true,
    listPriceMonthlyCents: 4900,
    listPriceAnnualCents: 49000
  }),
  pro: Object.freeze({
    planId: "pro",
    displayName: "Pro",
    seatLimit: 5,
    smsIncludedMonthly: 400,
    depositsEntitled: true,
    listPriceMonthlyCents: 9900,
    listPriceAnnualCents: 99000
  })
});

export function resolvePlanCatalogEntry(planId) {
  const key = String(planId || "").trim().toLowerCase();
  return PLAN_CATALOG[key] || PLAN_CATALOG.free;
}

export function resolveStripePriceId(planId, interval = "month", env = process.env) {
  const plan = String(planId || "").trim().toLowerCase();
  const billingInterval = String(interval || "month").trim().toLowerCase() === "year"
    ? "year"
    : "month";

  const envKeyByPlan = {
    starter: {
      month: "TRADEFLOW_STRIPE_PRICE_STARTER_MONTHLY",
      year: "TRADEFLOW_STRIPE_PRICE_STARTER_ANNUAL"
    },
    pro: {
      month: "TRADEFLOW_STRIPE_PRICE_PRO_MONTHLY",
      year: "TRADEFLOW_STRIPE_PRICE_PRO_ANNUAL"
    }
  };

  const keys = envKeyByPlan[plan];
  if (!keys) {
    return "";
  }

  return String(env[keys[billingInterval]] || "").trim();
}

export function resolveSmsMeteredPriceId(env = process.env) {
  return String(env.TRADEFLOW_STRIPE_PRICE_SMS_METERED || "").trim();
}

export function publicPricingPayload() {
  return {
    currency: "USD",
    overagePerSmsCents: SMS_OVERAGE_UNIT_AMOUNT_CENTS,
    plans: [
      {
        planId: "starter",
        displayName: "Starter",
        monthlyCents: 4900,
        annualCents: 49000,
        seatLimit: 2,
        smsIncludedMonthly: 100
      },
      {
        planId: "pro",
        displayName: "Pro",
        monthlyCents: 9900,
        annualCents: 99000,
        seatLimit: 5,
        smsIncludedMonthly: 400
      }
    ],
    notes: [
      "Billed per organization workspace",
      "SMS overage auto-metered at $0.02 per message",
      "AI voice/extraction bundled — no job caps in MVP",
      "Pilot orgs stay free until they card Starter"
    ]
  };
}
