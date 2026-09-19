import test from "node:test";
import assert from "node:assert/strict";
import { createProviderPipeline, ProviderRequestError } from "../apps/backend/src/provider-pipeline.js";
import { createJsonResponse } from "./helpers/http-test-helpers.js";
import { makeProviderJob as makeJob } from "./helpers/job-fixtures.js";

function createAbortError(message = "request aborted") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

test("phase 3 contract: OpenAI valid JSON content returns provider extraction", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "Completed faucet repair",
                lineItems: [
                  { description: "Labor", quantity: 2, unitPrice: 95 },
                  { description: "Parts", quantity: 1, unitPrice: 28.5 }
                ],
                recommendedFollowUp: "Check pressure next visit",
                customerMessage: "Hi Sarah, this is complete."
              })
            }
          }
        ]
      })
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took two hours. Parts were 28 dollars."
  });

  assert.equal(result.meta.source, "provider");
  assert.equal(result.meta.usedFallback, false);
  assert.match(result.meta.reason, /openai/);
  assert.equal(result.extraction.summary, "Completed faucet repair");
  assert.equal(result.extraction.lineItems.length, 2);
  assert.equal(result.extraction.lineItems[0].total, 190);
  assert.equal(result.extraction.lineItems[1].total, 28.5);
});

test("phase 3 contract: malformed OpenAI content falls back in non-strict mode", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        choices: [
          {
            message: {
              content: "not valid json content"
            }
          }
        ]
      })
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Replaced valve. Labor took one hour. Parts were 30 dollars."
  });

  assert.equal(result.meta.source, "heuristic_fallback");
  assert.equal(result.meta.usedFallback, true);
  assert.equal(result.meta.reason, "openai_content_not_json");
  assert.ok(Array.isArray(result.extraction.lineItems));
  assert.ok(result.extraction.lineItems.length >= 1);
});

test("phase 3 contract: strict mode fails when provider URL is outside allowlist", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "openai-key",
      TRADEFLOW_OPENAI_URL: "https://blocked-provider.test/v1/chat/completions",
      TRADEFLOW_PROVIDER_ALLOWED_HOSTS: "allowed-provider.test"
    },
    fetchImpl: async () => {
      throw new Error("fetch should not be called when allowlist rejects provider endpoint");
    }
  });

  await assert.rejects(
    () =>
      pipeline.extract({
        job: makeJob(),
        transcript: "Replaced valve. Labor took one hour. Parts were 30 dollars."
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /strict mode.*extraction provider configuration is missing/i);
      return true;
    }
  );
});

test("phase 3 contract: strict mode surfaces Deepgram upstream HTTP failures", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async () => createJsonResponse(503, { error: "service unavailable" })
  });

  await assert.rejects(
    () =>
      pipeline.transcribe({
        transcript: "fallback transcript should not be used",
        audioBase64: Buffer.from("audio-bytes").toString("base64"),
        mimeType: "audio/wav"
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /deepgram_http_503/);
      return true;
    }
  );
});

test("phase 3 contract: strict mode surfaces OpenAI timeout failures", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async () => {
      throw createAbortError("operation aborted");
    }
  });

  await assert.rejects(
    () =>
      pipeline.extract({
        job: makeJob(),
        transcript: "Replaced valve. Labor took one hour. Parts were 30 dollars."
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /openai_timeout/);
      return true;
    }
  );
});

test("phase 3 contract: strict mode surfaces Deepgram empty transcript responses", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [{ transcript: "" }]
            }
          ]
        }
      })
  });

  await assert.rejects(
    () =>
      pipeline.transcribe({
        transcript: "fallback transcript should not be used in strict mode",
        audioBase64: Buffer.from("audio-bytes").toString("base64"),
        mimeType: "audio/wav"
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /deepgram_empty_transcript/);
      return true;
    }
  );
});

test("phase 3 contract: Deepgram word-level responses reconstruct a transcript instead of failing empty", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [
                {
                  words: [
                    { word: "replaced" },
                    { word: "the" },
                    { word: "valve" }
                  ]
                }
              ]
            }
          ]
        }
      })
  });

  const result = await pipeline.transcribe({
    transcript: "fallback transcript should not be used",
    audioBase64: Buffer.from("audio-bytes").toString("base64"),
    mimeType: "audio/wav"
  });

  assert.equal(result.transcript, "replaced the valve");
  assert.equal(result.meta.usedFallback, false);
});

test("phase 3 contract: wrapped extraction payloads are accepted from OpenAI content", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                extraction: {
                  summary: "Completed wrapped extraction output",
                  lineItems: [
                    { description: "Labor", quantity: 1.5, unitPrice: 110, total: 165 }
                  ],
                  recommendedFollowUp: "Check pressure after 48 hours.",
                  customerMessage: "Your repair is complete."
                }
              })
            }
          }
        ]
      })
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took an hour and a half at 110 per hour."
  });

  assert.equal(result.meta.source, "provider");
  assert.equal(result.meta.usedFallback, false);
  assert.match(result.meta.reason, /openai/);
  assert.equal(result.extraction.summary, "Completed wrapped extraction output");
  assert.equal(result.extraction.lineItems.length, 1);
  assert.equal(result.extraction.lineItems[0].total, 165);
});

test("phase 3 contract: strict mode surfaces empty OpenAI content responses", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        choices: [
          {
            message: {
              content: "   "
            }
          }
        ]
      })
  });

  await assert.rejects(
    () =>
      pipeline.extract({
        job: makeJob(),
        transcript: "Replaced valve. Labor took one hour. Parts were 30 dollars."
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /openai_empty_content/);
      return true;
    }
  );
});

test("phase 3 contract: OpenAI request context preserves org id and noisy transcript text", async () => {
  let capturedRequestBody = null;
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async (_url, init = {}) => {
      capturedRequestBody = JSON.parse(init.body);
      return createJsonResponse(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "Noisy transcript extracted correctly",
                lineItems: [
                  { description: "Labor", quantity: 1, unitPrice: 95, total: 95 }
                ],
                recommendedFollowUp: "No follow-up needed.",
                customerMessage: "Repair complete."
              })
            }
          }
        ]
      });
    }
  });

  const noisyTranscript = "  uh... replaced valve,\n tested pressure at 78 psi; no leak now.  ";
  await pipeline.extract({
    job: makeJob(),
    transcript: noisyTranscript,
    orgId: "org-noisy-test"
  });

  assert.ok(capturedRequestBody);
  const userMessage = capturedRequestBody.messages.find((message) => message.role === "user");
  assert.ok(userMessage);
  const contextPayload = JSON.parse(userMessage.content);

  assert.equal(contextPayload.orgId, "org-noisy-test");
  assert.equal(contextPayload.transcript, "uh... replaced valve,\n tested pressure at 78 psi; no leak now.");
});
