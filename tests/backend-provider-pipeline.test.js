import test from "node:test";
import assert from "node:assert/strict";
import { createProviderPipeline } from "../backend/src/provider-pipeline.js";

function createJsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

function makeJob(overrides = {}) {
  return {
    customer: {
      name: "Sarah Martinez",
      phone: "555-0148",
      address: "118 Oak Street"
    },
    tradeType: "Plumbing",
    laborRate: 95,
    rawTranscript: "",
    ...overrides
  };
}

test("provider pipeline returns validated provider transcript", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_TRANSCRIPTION_PROVIDER_URL: "https://provider.test/transcribe"
    },
    fetchImpl: async () => createJsonResponse(200, { transcript: "  normalized transcript  " })
  });

  const result = await pipeline.transcribe({
    transcript: "raw"
  });

  assert.equal(result.transcript, "normalized transcript");
  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.meta.source, "provider");
});

test("provider pipeline falls back to input transcript when provider output is invalid", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_TRANSCRIPTION_PROVIDER_URL: "https://provider.test/transcribe"
    },
    fetchImpl: async () => createJsonResponse(200, { value: "not-supported" })
  });

  const result = await pipeline.transcribe({
    transcript: "fallback transcript"
  });

  assert.equal(result.transcript, "fallback transcript");
  assert.equal(result.meta.usedFallback, true);
  assert.equal(result.meta.source, "transcript_input");
});

test("provider pipeline validates extraction provider output", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_EXTRACTION_PROVIDER_URL: "https://provider.test/extract"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        summary: " Completed faucet repair ",
        lineItems: [
          { description: " Labor ", quantity: "2", unitPrice: "95" },
          { description: "Parts", quantity: 1, unitPrice: "$28.50" }
        ],
        recommendedFollowUp: " Check pressure next visit ",
        customerMessage: "Hi Sarah, this is complete."
      })
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took two hours. Parts were 28 dollars."
  });

  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.extraction.summary, "Completed faucet repair");
  assert.equal(result.extraction.lineItems.length, 2);
  assert.equal(result.extraction.lineItems[0].total, 190);
  assert.equal(result.extraction.lineItems[1].total, 28.5);
});

test("provider pipeline falls back to heuristic extraction when provider shape is invalid", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_EXTRACTION_PROVIDER_URL: "https://provider.test/extract"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        summary: "missing fields"
      })
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Replaced valve. Labor took one hour. Parts were 30 dollars."
  });

  assert.equal(result.meta.usedFallback, true);
  assert.equal(result.meta.source, "heuristic_fallback");
  assert.ok(Array.isArray(result.extraction.lineItems));
  assert.ok(result.extraction.lineItems.length >= 1);
});
