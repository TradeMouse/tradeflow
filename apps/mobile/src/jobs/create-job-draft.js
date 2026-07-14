import { sanitizeString } from "../utils/sanitize.js";

const DEFAULT_TRADE_TYPE = "general";
const DEFAULT_URGENCY = "normal";

const TRADE_TEMPLATES = Object.freeze({
  general: Object.freeze({
    label: "General Service",
    laborRate: 95,
    starterLineItems: Object.freeze([
      Object.freeze({
        role: "labor",
        description: "Initial site assessment",
        quantity: 1,
        unitPrice: 95
      })
    ])
  }),
  plumbing: Object.freeze({
    label: "Plumbing",
    laborRate: 125,
    starterLineItems: Object.freeze([
      Object.freeze({
        role: "labor",
        description: "Plumbing diagnostic and repair labor",
        quantity: 1,
        unitPrice: 125
      }),
      Object.freeze({
        role: "materials",
        description: "Common fittings and consumables allowance",
        quantity: 1,
        unitPrice: 35
      })
    ])
  }),
  electrical: Object.freeze({
    label: "Electrical",
    laborRate: 135,
    starterLineItems: Object.freeze([
      Object.freeze({
        role: "labor",
        description: "Electrical troubleshooting labor",
        quantity: 1,
        unitPrice: 135
      }),
      Object.freeze({
        role: "materials",
        description: "Standard breakers/wiring material allowance",
        quantity: 1,
        unitPrice: 45
      })
    ])
  }),
  hvac: Object.freeze({
    label: "HVAC",
    laborRate: 145,
    starterLineItems: Object.freeze([
      Object.freeze({
        role: "labor",
        description: "HVAC service diagnostic labor",
        quantity: 1,
        unitPrice: 145
      }),
      Object.freeze({
        role: "materials",
        description: "Filter and refrigerant service allowance",
        quantity: 1,
        unitPrice: 55
      })
    ])
  }),
  carpentry: Object.freeze({
    label: "Carpentry",
    laborRate: 115,
    starterLineItems: Object.freeze([
      Object.freeze({
        role: "labor",
        description: "Carpentry labor",
        quantity: 2,
        unitPrice: 115
      }),
      Object.freeze({
        role: "materials",
        description: "Fasteners and framing materials allowance",
        quantity: 1,
        unitPrice: 40
      })
    ])
  })
});

const URGENCY_OPTIONS = Object.freeze([
  Object.freeze({ value: "low", label: "Low" }),
  Object.freeze({ value: "normal", label: "Normal" }),
  Object.freeze({ value: "high", label: "High" }),
  Object.freeze({ value: "emergency", label: "Emergency" })
]);

const TRADE_TYPE_OPTIONS = Object.freeze(
  Object.keys(TRADE_TEMPLATES).map((value) =>
    Object.freeze({
      value,
      label: TRADE_TEMPLATES[value].label
    })
  )
);

export {
  DEFAULT_TRADE_TYPE,
  DEFAULT_URGENCY,
  TRADE_TYPE_OPTIONS,
  URGENCY_OPTIONS,
  buildCreateJobDraft,
  buildQuickDraftJob,
  buildDraftSummary,
  buildRecommendedFollowUp,
  buildStarterLineItems,
  getTradeTemplate,
  hashToken,
  normalizeLaborRate,
  resolveDraftId,
  resolveLaborRate,
  resolveNowIso,
  sanitizeTradeType,
  sanitizeQuantity,
  sanitizeUrgency,
  toCurrency,
  urgencyToLabel
};

function buildCreateJobDraft(intake, options = {}) {
  const source = intake && typeof intake === "object" ? intake : {};
  const nowIso = resolveNowIso(options.nowIso);
  const tradeType = sanitizeTradeType(source.tradeType);
  const tradeTemplate = getTradeTemplate(tradeType, options.defaultLaborRate);
  const urgency = sanitizeUrgency(source.urgency);
  const scopeNotes = sanitizeString(source.scopeNotes, "");
  const location = sanitizeString(source.customerAddress, "");
  const summary = buildDraftSummary({
    urgency,
    scopeNotes
  });

  return {
    id: resolveDraftId(options, nowIso),
    customer: {
      name: sanitizeString(source.customerName, "New Customer"),
      phone: sanitizeString(source.customerPhone, ""),
      address: location
    },
    tradeType,
    laborRate: tradeTemplate.laborRate,
    rawTranscript: "",
    photos: [],
    status: "draft",
    scheduledFor: "",
    assignedTo: "",
    summary,
    lineItems: tradeTemplate.starterLineItems,
    recommendedFollowUp: buildRecommendedFollowUp(urgency),
    customerMessage: "",
    createdAt: nowIso
  };
}

function buildQuickDraftJob(options = {}) {
  return buildCreateJobDraft(
    {
      customerName: "New Customer",
      customerPhone: "",
      customerAddress: "",
      tradeType: DEFAULT_TRADE_TYPE,
      urgency: DEFAULT_URGENCY,
      scopeNotes: ""
    },
    options
  );
}

function getTradeTemplate(tradeType, defaultLaborRate) {
  const normalizedTradeType = sanitizeTradeType(tradeType);
  const template = TRADE_TEMPLATES[normalizedTradeType];
  return buildResolvedTradeTemplate(template, defaultLaborRate, normalizedTradeType);
}

function buildResolvedTradeTemplate(template, defaultLaborRate, tradeType) {
  const effectiveLaborRate = resolveLaborRate(defaultLaborRate, template.laborRate);
  return {
    tradeType,
    label: template.label,
    laborRate: toCurrency(effectiveLaborRate),
    starterLineItems: buildStarterLineItems(template.starterLineItems, effectiveLaborRate)
  };
}

function resolveNowIso(nowIso) {
  if (typeof nowIso === "string" && nowIso.trim()) {
    return nowIso.trim();
  }
  return new Date().toISOString();
}

function resolveDraftId(options, nowIso) {
  if (typeof options.generateId === "function") {
    const generated = sanitizeString(options.generateId({ nowIso }), "");
    if (generated) {
      return generated;
    }
  }

  const suffixSource = `${Math.random()}-${Date.now()}`;
  const suffix = hashToken(suffixSource).slice(0, 8);
  return `mobile-draft-${nowIso.replace(/[^0-9]/g, "").slice(0, 14)}-${suffix}`;
}

function buildDraftSummary({ urgency, scopeNotes }) {
  const parts = [];
  const urgencyLabel = urgencyToLabel(urgency);
  if (urgencyLabel) {
    parts.push(`Urgency: ${urgencyLabel}`);
  }
  if (scopeNotes) {
    parts.push(`Scope: ${scopeNotes}`);
  }
  return parts.join("\n");
}

function buildRecommendedFollowUp(urgency) {
  switch (sanitizeUrgency(urgency)) {
    case "emergency":
      return "Dispatch immediately and confirm on-site ETA with customer.";
    case "high":
      return "Follow up within 2 hours to lock schedule and materials.";
    case "low":
      return "Confirm schedule window in the next 1-2 business days.";
    case "normal":
    default:
      return "Confirm estimate details and schedule next available service window.";
  }
}

function buildStarterLineItems(items, laborRateOverride) {
  if (!Array.isArray(items)) {
    return [];
  }

  return items.map((item) => {
    const description = sanitizeString(item?.description, "Labor");
    const quantity = sanitizeQuantity(item?.quantity);
    const templateUnitPrice = toCurrency(item?.unitPrice);
    const unitPrice = item?.role === "labor"
      ? toCurrency(resolveLaborRate(laborRateOverride, templateUnitPrice))
      : templateUnitPrice;
    const total = toCurrency(quantity * unitPrice);
    return {
      description,
      quantity,
      unitPrice,
      total
    };
  });
}

function sanitizeQuantity(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 1;
  }
  return Math.max(1, Math.round(parsed * 100) / 100);
}

function toCurrency(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.round(parsed * 100) / 100;
}

function resolveLaborRate(defaultLaborRate, fallbackLaborRate) {
  const resolvedDefault = normalizeLaborRate(defaultLaborRate);
  if (resolvedDefault !== null) {
    return resolvedDefault;
  }

  const resolvedFallback = normalizeLaborRate(fallbackLaborRate);
  return resolvedFallback !== null ? resolvedFallback : 0;
}

function normalizeLaborRate(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }

  return Math.round(parsed * 100) / 100;
}

function sanitizeTradeType(value) {
  const normalized = sanitizeString(value, DEFAULT_TRADE_TYPE).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TRADE_TEMPLATES, normalized)) {
    return normalized;
  }
  return DEFAULT_TRADE_TYPE;
}

function sanitizeUrgency(value) {
  const normalized = sanitizeString(value, DEFAULT_URGENCY).toLowerCase();
  const found = URGENCY_OPTIONS.some((item) => item.value === normalized);
  return found ? normalized : DEFAULT_URGENCY;
}

function urgencyToLabel(value) {
  const normalized = sanitizeUrgency(value);
  const found = URGENCY_OPTIONS.find((item) => item.value === normalized);
  return found ? found.label : "Normal";
}

function hashToken(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
