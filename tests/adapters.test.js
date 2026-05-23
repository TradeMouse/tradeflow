import test from "node:test";
import assert from "node:assert/strict";
import {
  HeuristicAIExtractionAdapter,
  ProviderReadyStructuredExtractionAdapter,
  ProviderReadyTranscriptionAdapter,
  normalizeLineItems,
  validateAndNormalizeStructuredExtraction
} from "../apps/web/src/adapters.js";
import { createCustomer, createJob } from "../apps/web/src/domain.js";

function makeJob() {
  return createJob({
    customer: createCustomer({
      name: "Sarah Martinez",
      phone: "555-0148",
      address: "118 Oak Street"
    }),
    tradeType: "Plumbing",
    laborRate: 95,
    transcript: "",
    photos: []
  });
}

test("provider transcription returns validated provider output", async () => {
  const adapter = new ProviderReadyTranscriptionAdapter({
    provider: async () => ({ transcript: "  cleaned transcript  " })
  });

  const transcript = await adapter.transcribe({
    transcript: "raw transcript"
  });

  assert.equal(transcript, "cleaned transcript");
});

test("provider transcription falls back to deterministic mock behavior on invalid provider output", async () => {
  const adapter = new ProviderReadyTranscriptionAdapter({
    provider: async () => ({ value: "not supported" })
  });

  const transcript = await adapter.transcribe({
    transcript: "  fallback transcript  "
  });

  assert.equal(transcript, "fallback transcript");
});

test("structured extraction validates provider output and normalizes line-item totals", async () => {
  const adapter = new ProviderReadyStructuredExtractionAdapter({
    provider: async () => ({
      summary: " Completed faucet repair ",
      lineItems: [
        { description: " Labor ", quantity: "2", unitPrice: "95", total: 1 },
        { description: "Parts and materials", quantity: 1, unitPrice: "$28.50", total: 999 }
      ],
      recommendedFollowUp: " Check water pressure next visit ",
      customerMessage: "Hi Sarah, this is complete."
    })
  });

  const draft = await adapter.extract({
    job: makeJob(),
    transcript: "Labor took two hours. Parts were twenty eight dollars."
  });

  assert.equal(draft.summary, "Completed faucet repair");
  assert.equal(draft.lineItems.length, 2);
  assert.equal(draft.lineItems[0].quantity, 2);
  assert.equal(draft.lineItems[0].unitPrice, 95);
  assert.equal(draft.lineItems[0].total, 190);
  assert.equal(draft.lineItems[1].unitPrice, 28.5);
  assert.equal(draft.lineItems[1].total, 28.5);
});

test("structured extraction accepts optional voice-derived customer contact fields", async () => {
  const adapter = new ProviderReadyStructuredExtractionAdapter({
    provider: async () => ({
      summary: "Completed faucet repair",
      lineItems: [
        { description: "Labor", quantity: 1, unitPrice: 95 }
      ],
      recommendedFollowUp: "No follow-up needed.",
      customerMessage: "Estimate is ready.",
      customer: {
        name: "  Jordan Lee  ",
        phone: "  555-222-3333  ",
        address: "  19 Pine Road  ",
        email: "  jordan@example.com  "
      }
    })
  });

  const draft = await adapter.extract({
    job: makeJob(),
    transcript: "Customer is Jordan Lee. Phone is 555-222-3333. Email is jordan@example.com. Address is 19 Pine Road."
  });

  assert.deepEqual(draft.customer, {
    name: "Jordan Lee",
    phone: "555-222-3333",
    address: "19 Pine Road",
    email: "jordan@example.com"
  });
});
test("structured extraction falls back to heuristic when provider output shape is invalid", async () => {
  const job = makeJob();
  const transcript = "Replaced kitchen trap. Labor took one hour. Parts were 30 dollars.";
  const heuristic = new HeuristicAIExtractionAdapter();
  const expected = await heuristic.extract({ job, transcript });

  const adapter = new ProviderReadyStructuredExtractionAdapter({
    provider: async () => ({
      summary: "Missing required fields"
    })
  });

  const actual = await adapter.extract({ job, transcript });

  assert.deepEqual(actual, expected);
});

test("structured extraction falls back to heuristic on malformed JSON provider payload", async () => {
  const job = makeJob();
  const transcript = "Installed pressure regulator. Labor took one hour. Parts were 50 dollars.";
  const heuristic = new HeuristicAIExtractionAdapter();
  const expected = await heuristic.extract({ job, transcript });

  const adapter = new ProviderReadyStructuredExtractionAdapter({
    provider: async () => "{summary:"
  });

  const actual = await adapter.extract({ job, transcript });

  assert.deepEqual(actual, expected);
});

test("schema helper rejects invalid extraction shape", async () => {
  await assert.rejects(
    async () =>
      validateAndNormalizeStructuredExtraction({
        summary: "ok",
        lineItems: [],
        recommendedFollowUp: "none",
        customerMessage: "msg"
      }),
    /lineItems must be a non-empty array/
  );
});

test("line-item normalization helper recalculates totals deterministically", () => {
  const items = normalizeLineItems([
    { description: "Labor", quantity: "1.5", unitPrice: "100", total: 999 },
    { description: "Parts", quantity: "1", unitPrice: "30", total: 2 }
  ]);

  assert.equal(items[0].total, 150);
  assert.equal(items[1].total, 30);
});

