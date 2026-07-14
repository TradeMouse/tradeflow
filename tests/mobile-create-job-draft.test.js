import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCreateJobDraft,
  buildDraftSummary,
  buildRecommendedFollowUp,
  buildStarterLineItems,
  buildQuickDraftJob,
  getTradeTemplate,
  TRADE_TYPE_OPTIONS,
  hashToken,
  normalizeLaborRate,
  resolveDraftId,
  resolveLaborRate,
  resolveNowIso,
  sanitizeTradeType,
  sanitizeQuantity,
  sanitizeUrgency,
  toCurrency,
  urgencyToLabel,
  URGENCY_OPTIONS
} from "../apps/mobile/src/jobs/create-job-draft.js";

const FIXED_NOW_ISO = "2026-05-20T18:30:00.000Z";

test("buildCreateJobDraft maps draft seed fields and summary", () => {
  const draft = buildCreateJobDraft(
    {
      customerName: "  Alex Customer  ",
      customerPhone: "  +1 (555) 010-2222  ",
      customerAddress: "  42 Service Lane  ",
      tradeType: "Plumbing",
      urgency: " high ",
      scopeNotes: "  Replace leaking shutoff valve  "
    },
    {
      nowIso: FIXED_NOW_ISO,
      generateId: () => "draft-seed-001"
    }
  );

  assert.equal(draft.id, "draft-seed-001");
  assert.equal(draft.createdAt, FIXED_NOW_ISO);
  assert.equal(draft.customer.name, "Alex Customer");
  assert.equal(draft.customer.phone, "+1 (555) 010-2222");
  assert.equal(draft.customer.address, "42 Service Lane");
  assert.equal(draft.tradeType, "plumbing");
  assert.equal(draft.laborRate, 125);
  assert.equal(draft.status, "draft");
  assert.equal(draft.rawTranscript, "");
  assert.deepEqual(draft.photos, []);
  assert.equal(
    draft.summary,
    "Urgency: High\nScope: Replace leaking shutoff valve"
  );
  assert.equal(
    draft.recommendedFollowUp,
    "Follow up within 2 hours to lock schedule and materials."
  );
});

test("buildCreateJobDraft applies trade-specific labor rate and starter items", () => {
  const cases = [
    {
      tradeType: "electrical",
      laborRate: 135,
      expectedLineItems: [
        {
          description: "Electrical troubleshooting labor",
          quantity: 1,
          unitPrice: 135,
          total: 135
        },
        {
          description: "Standard breakers/wiring material allowance",
          quantity: 1,
          unitPrice: 45,
          total: 45
        }
      ]
    },
    {
      tradeType: "carpentry",
      laborRate: 115,
      expectedLineItems: [
        {
          description: "Carpentry labor",
          quantity: 2,
          unitPrice: 115,
          total: 230
        },
        {
          description: "Fasteners and framing materials allowance",
          quantity: 1,
          unitPrice: 40,
          total: 40
        }
      ]
    }
  ];

  for (const testCase of cases) {
    const draft = buildCreateJobDraft(
      {
        tradeType: testCase.tradeType
      },
      {
        nowIso: FIXED_NOW_ISO,
        generateId: () => `draft-${testCase.tradeType}`
      }
    );

    assert.equal(draft.tradeType, testCase.tradeType);
    assert.equal(draft.laborRate, testCase.laborRate);
    assert.deepEqual(draft.lineItems, testCase.expectedLineItems);
  }
});

test("buildCreateJobDraft applies organization default labor rate when provided", () => {
  const draft = buildCreateJobDraft(
    {
      tradeType: "plumbing"
    },
    {
      nowIso: FIXED_NOW_ISO,
      generateId: () => "draft-org-default",
      defaultLaborRate: 142.75
    }
  );

  assert.equal(draft.tradeType, "plumbing");
  assert.equal(draft.laborRate, 142.75);
  assert.deepEqual(draft.lineItems, [
    {
      description: "Plumbing diagnostic and repair labor",
      quantity: 1,
      unitPrice: 142.75,
      total: 142.75
    },
    {
      description: "Common fittings and consumables allowance",
      quantity: 1,
      unitPrice: 35,
      total: 35
    }
  ]);
});

test("buildCreateJobDraft changes recommended follow-up by urgency", () => {
  const expectedByUrgency = {
    emergency: "Dispatch immediately and confirm on-site ETA with customer.",
    high: "Follow up within 2 hours to lock schedule and materials.",
    normal: "Confirm estimate details and schedule next available service window.",
    low: "Confirm schedule window in the next 1-2 business days."
  };

  for (const [urgency, expectedFollowUp] of Object.entries(expectedByUrgency)) {
    const draft = buildCreateJobDraft(
      {
        urgency
      },
      {
        nowIso: FIXED_NOW_ISO,
        generateId: () => `draft-${urgency}`
      }
    );

    assert.equal(draft.recommendedFollowUp, expectedFollowUp);
  }
});

test("buildQuickDraftJob returns a valid baseline quick draft", () => {
  const draft = buildQuickDraftJob({
    nowIso: FIXED_NOW_ISO,
    generateId: () => "quick-draft-001"
  });

  assert.equal(draft.id, "quick-draft-001");
  assert.equal(draft.createdAt, FIXED_NOW_ISO);
  assert.equal(draft.customer.name, "New Customer");
  assert.equal(draft.customer.phone, "");
  assert.equal(draft.customer.address, "");
  assert.equal(draft.tradeType, "general");
  assert.equal(draft.laborRate, 95);
  assert.equal(draft.summary, "Urgency: Normal");
  assert.equal(
    draft.recommendedFollowUp,
    "Confirm estimate details and schedule next available service window."
  );
  assert.deepEqual(draft.lineItems, [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 95,
      total: 95
    }
  ]);
});

test("buildQuickDraftJob applies organization default labor rate", () => {
  const draft = buildQuickDraftJob({
    nowIso: FIXED_NOW_ISO,
    generateId: () => "quick-default-001",
    defaultLaborRate: 132.25
  });

  assert.equal(draft.id, "quick-default-001");
  assert.equal(draft.laborRate, 132.25);
  assert.deepEqual(draft.lineItems, [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 132.25,
      total: 132.25
    }
  ]);
});

test("buildCreateJobDraft supports deterministic options path", () => {
  let nowIsoSeenByGenerateId = "";

  const draft = buildCreateJobDraft(
    {
      customerName: "Customer"
    },
    {
      nowIso: ` ${FIXED_NOW_ISO} `,
      generateId: ({ nowIso }) => {
        nowIsoSeenByGenerateId = nowIso;
        return `det-${nowIso}`;
      }
    }
  );

  assert.equal(nowIsoSeenByGenerateId, FIXED_NOW_ISO);
  assert.equal(draft.createdAt, FIXED_NOW_ISO);
  assert.equal(draft.id, `det-${FIXED_NOW_ISO}`);
});

test("buildCreateJobDraft sanitizes unknown trade/urgency and missing fields", () => {
  const draft = buildCreateJobDraft(
    {
      customerName: "   ",
      customerPhone: null,
      customerAddress: "   ",
      tradeType: "roofing",
      urgency: "rush-now",
      scopeNotes: 123
    },
    {
      nowIso: FIXED_NOW_ISO,
      generateId: () => "draft-fallback-001"
    }
  );

  assert.equal(draft.id, "draft-fallback-001");
  assert.equal(draft.customer.name, "New Customer");
  assert.equal(draft.customer.phone, "");
  assert.equal(draft.customer.address, "");
  assert.equal(draft.tradeType, "general");
  assert.equal(draft.laborRate, 95);
  assert.equal(draft.summary, "Urgency: Normal");
  assert.equal(
    draft.recommendedFollowUp,
    "Confirm estimate details and schedule next available service window."
  );
  assert.deepEqual(draft.lineItems, [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 95,
      total: 95
    }
  ]);
});

test("buildCreateJobDraft falls back to hashed ids and template defaults", () => {
  const draft = buildCreateJobDraft(
    {
      customerName: "   ",
      tradeType: "plumbing",
      urgency: "low",
      scopeNotes: "",
      customerPhone: "",
      customerAddress: ""
    },
    {
      nowIso: FIXED_NOW_ISO,
      generateId: () => "   ",
      defaultLaborRate: "not-a-number"
    }
  );

  assert.match(draft.id, /^mobile-draft-/);
  assert.equal(draft.customer.name, "New Customer");
  assert.equal(draft.tradeType, "plumbing");
  assert.equal(draft.laborRate, 125);
  assert.equal(draft.summary, "Urgency: Low");
  assert.equal(
    draft.recommendedFollowUp,
    "Confirm schedule window in the next 1-2 business days."
  );
  assert.deepEqual(draft.lineItems, [
    {
      description: "Plumbing diagnostic and repair labor",
      quantity: 1,
      unitPrice: 125,
      total: 125
    },
    {
      description: "Common fittings and consumables allowance",
      quantity: 1,
      unitPrice: 35,
      total: 35
    }
  ]);
});

test("trade draft helpers expose catalog values and normalize labor-rate fallbacks", () => {
  assert.deepEqual(
    TRADE_TYPE_OPTIONS.map((item) => item.value),
    ["general", "plumbing", "electrical", "hvac", "carpentry"]
  );
  assert.deepEqual(
    URGENCY_OPTIONS.map((item) => item.value),
    ["low", "normal", "high", "emergency"]
  );

  const general = getTradeTemplate("unknown", undefined);
  assert.equal(general.tradeType, "general");
  assert.equal(general.laborRate, 95);
  assert.deepEqual(general.starterLineItems, [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 95,
      total: 95
    }
  ]);

  const plumbing = getTradeTemplate(" plumbing ", "140.25");
  assert.equal(plumbing.tradeType, "plumbing");
  assert.equal(plumbing.laborRate, 140.25);
  assert.deepEqual(plumbing.starterLineItems, [
    {
      description: "Plumbing diagnostic and repair labor",
      quantity: 1,
      unitPrice: 140.25,
      total: 140.25
    },
    {
      description: "Common fittings and consumables allowance",
      quantity: 1,
      unitPrice: 35,
      total: 35
    }
  ]);

  const electrical = getTradeTemplate("electrical", 0);
  assert.equal(electrical.laborRate, 0);
  assert.equal(electrical.starterLineItems[0].unitPrice, 0);
  assert.equal(electrical.starterLineItems[0].total, 0);

  const hvac = getTradeTemplate("hvac", -5);
  assert.equal(hvac.laborRate, 145);
  assert.deepEqual(hvac.starterLineItems[0], {
    description: "HVAC service diagnostic labor",
    quantity: 1,
    unitPrice: 145,
    total: 145
  });

  const carpentry = getTradeTemplate("carpentry", "not-a-number");
  assert.equal(carpentry.laborRate, 115);
  assert.equal(carpentry.starterLineItems[0].quantity, 2);
  assert.equal(carpentry.starterLineItems[0].total, 230);
});

test("draft helper functions cover fallback paths and rounding behavior", () => {
  assert.equal(resolveNowIso(FIXED_NOW_ISO), FIXED_NOW_ISO);
  assert.match(resolveNowIso("   "), /^\d{4}-\d{2}-\d{2}T/);

  assert.equal(resolveDraftId({ generateId: () => "  custom-id  " }, FIXED_NOW_ISO), "custom-id");
  assert.match(resolveDraftId({ generateId: () => "   " }, FIXED_NOW_ISO), /^mobile-draft-20260520183000-[0-9a-f]{8}$/);

  assert.equal(buildDraftSummary({ urgency: "emergency", scopeNotes: "" }), "Urgency: Emergency");
  assert.equal(
    buildDraftSummary({ urgency: "low", scopeNotes: "Replace leaking valve" }),
    "Urgency: Low\nScope: Replace leaking valve"
  );

  assert.equal(buildRecommendedFollowUp("emergency"), "Dispatch immediately and confirm on-site ETA with customer.");
  assert.equal(buildRecommendedFollowUp("high"), "Follow up within 2 hours to lock schedule and materials.");
  assert.equal(buildRecommendedFollowUp("low"), "Confirm schedule window in the next 1-2 business days.");
  assert.equal(buildRecommendedFollowUp("unknown"), "Confirm estimate details and schedule next available service window.");

  assert.deepEqual(buildStarterLineItems(null, 100), []);
  assert.deepEqual(
    buildStarterLineItems(
      [
        {
          role: "labor",
          description: "  ",
          quantity: "-2",
          unitPrice: "bad"
        },
        {
          role: "materials",
          description: "Parts",
          quantity: "2.5",
          unitPrice: "7.125"
        }
      ],
      110
    ),
    [
      {
        description: "Labor",
        quantity: 1,
        unitPrice: 110,
        total: 110
      },
      {
        description: "Parts",
        quantity: 2.5,
        unitPrice: 7.13,
        total: 17.83
      }
    ]
  );

  assert.equal(sanitizeQuantity(-2), 1);
  assert.equal(sanitizeQuantity("2.25"), 2.25);
  assert.equal(toCurrency("bad"), 0);
  assert.equal(toCurrency("7.125"), 7.13);

  assert.equal(resolveLaborRate(undefined, "bad"), 0);
  assert.equal(resolveLaborRate(null, "140.25"), 140.25);
  assert.equal(resolveLaborRate("", 140.25), 140.25);
  assert.equal(resolveLaborRate(0, 95), 0);
  assert.equal(resolveLaborRate(-1, 95), 95);

  assert.equal(normalizeLaborRate(undefined), null);
  assert.equal(normalizeLaborRate(null), null);
  assert.equal(normalizeLaborRate(""), null);
  assert.equal(normalizeLaborRate("  "), null);
  assert.equal(normalizeLaborRate("12.345"), 12.35);
  assert.equal(normalizeLaborRate(-1), null);

  assert.equal(sanitizeTradeType(" HVAC "), "hvac");
  assert.equal(sanitizeTradeType("roofing"), "general");
  assert.equal(sanitizeUrgency(" HIGH "), "high");
  assert.equal(sanitizeUrgency("rush-now"), "normal");
  assert.equal(urgencyToLabel("emergency"), "Emergency");
  assert.equal(urgencyToLabel("rush-now"), "Normal");
  assert.equal(hashToken("abc"), hashToken("abc"));

  const emptyDraft = buildCreateJobDraft(null, {
    nowIso: "   ",
    generateId: () => "   ",
    defaultLaborRate: 0
  });

  assert.equal(emptyDraft.customer.name, "New Customer");
  assert.equal(emptyDraft.tradeType, "general");
  assert.equal(emptyDraft.laborRate, 0);
  assert.equal(emptyDraft.summary, "Urgency: Normal");
  assert.equal(emptyDraft.recommendedFollowUp, "Confirm estimate details and schedule next available service window.");
  assert.equal(Number.isNaN(Date.parse(emptyDraft.createdAt)), false);
  assert.match(emptyDraft.id, /^mobile-draft-\d{14}-[0-9a-f]{8}$/);
});
