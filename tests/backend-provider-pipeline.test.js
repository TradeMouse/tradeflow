import test from "node:test";
import assert from "node:assert/strict";
import { createProviderPipeline, ProviderRequestError } from "../apps/backend/src/provider-pipeline.js";
import { createJsonResponse } from "./helpers/http-test-helpers.js";
import { makeProviderJob as makeJob } from "./helpers/job-fixtures.js";

test("provider pipeline maps Deepgram response into validated transcript", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key",
      TRADEFLOW_DEEPGRAM_MODEL: "nova-3",
      TRADEFLOW_DEEPGRAM_LANGUAGE: "en"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [
                { transcript: "  repaired outdoor faucet and tested pressure  " }
              ]
            }
          ]
        }
      });
    }
  });

  const result = await pipeline.transcribe({
    audioBase64: Buffer.from("fake-audio-bytes").toString("base64"),
    mimeType: "audio/wav"
  });

  assert.equal(result.transcript, "repaired outdoor faucet and tested pressure");
  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.meta.source, "provider");
  assert.match(result.meta.reason, /deepgram/);

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.deepgram\.com\/v1\/listen\?/);
  assert.match(calls[0].url, /model=nova-3/);
  assert.match(calls[0].url, /language=en/);
  assert.equal(calls[0].init.headers.Authorization, "Token deepgram-key");
  assert.equal(calls[0].init.headers["Content-Type"], "audio/wav");
});

test("provider pipeline defaults Deepgram language to en when unset", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [
                { transcript: "transcribed speech" }
              ]
            }
          ]
        }
      });
    }
  });

  const result = await pipeline.transcribe({
    audioBase64: Buffer.from("fake-audio-bytes").toString("base64"),
    mimeType: "audio/wav"
  });

  assert.equal(result.transcript, "transcribed speech");
  assert.match(calls[0].url, /language=en/);
});

test("provider pipeline finds transcript in later Deepgram alternatives when the first is empty", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [
                { transcript: "" },
                { transcript: "  repaired outdoor faucet and tested pressure  " }
              ]
            }
          ]
        }
      })
  });

  const result = await pipeline.transcribe({
    audioBase64: Buffer.from("fake-audio-bytes").toString("base64"),
    mimeType: "audio/wav"
  });

  assert.equal(result.transcript, "repaired outdoor faucet and tested pressure");
  assert.equal(result.meta.usedFallback, false);
});

test("provider pipeline normalizes m4a transcription mime type to audio/mp4", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [
                { transcript: "repaired outdoor faucet and tested pressure" }
              ]
            }
          ]
        }
      });
    }
  });

  const result = await pipeline.transcribe({
    audioBase64: Buffer.from("fake-audio-bytes").toString("base64"),
    mimeType: "audio/m4a"
  });

  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.meta.source, "provider");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers["Content-Type"], "audio/mp4");
});

test("provider pipeline accepts custom https Deepgram URL", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key",
      TRADEFLOW_DEEPGRAM_URL: "https://speech.allowed-provider.test/v1/listen"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
        results: {
          channels: [
            {
              alternatives: [
                { transcript: "repaired outdoor faucet and tested pressure" }
              ]
            }
          ]
        }
      });
    }
  });

  const result = await pipeline.transcribe({
    audioBase64: Buffer.from("fake-audio-bytes").toString("base64"),
    mimeType: "audio/wav"
  });

  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.meta.source, "provider");
  assert.match(calls[0].url, /^https:\/\/speech\.allowed-provider\.test\/v1\/listen\?/);
});

test("provider pipeline rejects non-https remote provider URLs in strict URL mode", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key",
      TRADEFLOW_DEEPGRAM_URL: "http://insecure-provider.test/listen"
    },
    fetchImpl: async () => {
      throw new Error("fetch should not be called when URL policy rejects provider endpoint");
    }
  });

  await assert.rejects(
    () =>
      pipeline.transcribe({
        transcript: "fallback transcript"
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /strict mode.*transcription provider configuration is missing/i);
      return true;
    }
  );
});

test("provider pipeline allows localhost http provider URL for development", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_EXTRACTION_PROVIDER_URL: "http://localhost:4010/extract",
      TRADEFLOW_EXTRACTION_PROVIDER_KEY: "local-dev-key",
      TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP: "true"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
        summary: "Legacy output",
        lineItems: [
          { description: "Labor", quantity: 1, unitPrice: 95 }
        ],
        recommendedFollowUp: "No follow-up needed.",
        customerMessage: "Done."
      });
    }
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took one hour."
  });

  assert.equal(result.meta.source, "provider");
  assert.equal(result.meta.usedFallback, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://localhost:4010/extract");
});



test("provider pipeline rejects private-address provider URLs by default", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "openai-key",
      TRADEFLOW_OPENAI_URL: "https://127.0.0.1/v1/chat/completions"
    },
    fetchImpl: async () => {
      throw new Error("fetch should not be called when private-address URL is rejected");
    }
  });

  await assert.rejects(
    () =>
      pipeline.extract({
        job: makeJob(),
        transcript: "Replaced valve."
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /strict mode.*extraction provider configuration is missing/i);
      return true;
    }
  );
});
test("provider pipeline allows hostlisted provider URL", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_OPENAI_API_KEY: "openai-key",
      TRADEFLOW_OPENAI_URL: "https://allowed-provider.test/v1/chat/completions",
      TRADEFLOW_PROVIDER_ALLOWED_HOSTS: "allowed-provider.test"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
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
      });
    }
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took two hours. Parts were 28 dollars."
  });

  assert.equal(result.meta.source, "provider");
  assert.equal(result.meta.usedFallback, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://allowed-provider.test/v1/chat/completions");
});

test("provider pipeline rejects provider URL outside allowlist and strict mode fails closed", async () => {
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
        transcript: "Replaced valve."
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /strict mode.*extraction provider configuration is missing/i);
      return true;
    }
  );
});

test("provider pipeline falls back to input transcript when Deepgram fails", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_DEEPGRAM_API_KEY: "deepgram-key"
    },
    fetchImpl: async () => {
      throw new Error("deepgram down");
    }
  });

  const result = await pipeline.transcribe({
    transcript: "fallback transcript"
  });

  assert.equal(result.transcript, "fallback transcript");
  assert.equal(result.meta.usedFallback, true);
  assert.equal(result.meta.source, "transcript_input");
});

test("provider pipeline strict mode fails fast when transcription provider config is missing", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true"
    },
    fetchImpl: async () => {
      throw new Error("fetch should not be called when provider config is missing");
    }
  });

  await assert.rejects(
    () => pipeline.transcribe({ transcript: "fallback transcript" }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /strict mode.*transcription provider configuration is missing/i);
      return true;
    }
  );
});

test("provider pipeline strict mode disables transcript fallback when provider output is invalid", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_TRANSCRIPTION_PROVIDER_URL: "https://legacy-provider.test/transcribe",
      TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY: "legacy-key"
    },
    fetchImpl: async () => createJsonResponse(200, { transcript: "" })
  });

  await assert.rejects(
    () => pipeline.transcribe({ transcript: "fallback transcript" }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /strict mode/i);
      return true;
    }
  );
});

test("provider pipeline maps OpenAI structured output into validated extraction", async () => {
  const calls = [];
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_OPENAI_API_KEY: "openai-key",
      TRADEFLOW_OPENAI_MODEL: "gpt-4o-mini"
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, init });
      return createJsonResponse(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: " Completed faucet repair ",
                lineItems: [
                  { description: " Labor ", quantity: 2, unitPrice: 95 },
                  { description: "Parts", quantity: 1, unitPrice: 28.5 }
                ],
                recommendedFollowUp: " Check pressure next visit ",
                customerMessage: "Hi Sarah, this is complete.",
                customer: {
                  name: "Jordan Lee",
                  phone: "555-222-3333",
                  address: "19 Pine Road",
                  email: "jordan@example.com"
                }
              })
            }
          }
        ]
      });
    }
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took two hours. Parts were 28 dollars."
  });

  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.meta.source, "provider");
  assert.match(result.meta.reason, /openai/);
  assert.equal(result.extraction.summary, "Completed faucet repair");
  assert.equal(result.extraction.lineItems.length, 2);
  assert.equal(result.extraction.lineItems[0].total, 190);
  assert.equal(result.extraction.lineItems[1].total, 28.5);
  assert.deepEqual(result.extraction.customer, {
    name: "Jordan Lee",
    phone: "555-222-3333",
    address: "19 Pine Road",
    email: "jordan@example.com"
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer openai-key");

  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, "gpt-4o-mini");
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.ok(body.response_format.json_schema.schema.properties.customer);
  assert.ok(body.response_format.json_schema.schema.required.includes("customer"));
  assert.deepEqual(body.response_format.json_schema.schema.properties.customer.type, ["object", "null"]);
  assert.deepEqual(body.response_format.json_schema.schema.properties.customer.required, ["name", "phone", "address", "email"]);
});

test("provider pipeline falls back to heuristic extraction when OpenAI output is invalid", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_OPENAI_API_KEY: "openai-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "missing required fields"
              })
            }
          }
        ]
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

test("provider pipeline strict mode fails fast when extraction provider config is missing", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true"
    },
    fetchImpl: async () => {
      throw new Error("fetch should not be called when provider config is missing");
    }
  });

  await assert.rejects(
    () =>
      pipeline.extract({
        job: makeJob(),
        transcript: "Replaced valve."
      }),
    (error) => {
      assert.equal(error instanceof ProviderRequestError, true);
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /strict mode.*extraction provider configuration is missing/i);
      return true;
    }
  );
});

test("provider pipeline strict mode disables heuristic fallback when provider output is invalid", async () => {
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
                summary: "missing required fields"
              })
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
      assert.match(error.message, /strict mode/i);
      return true;
    }
  );
});

test("provider pipeline keeps legacy extraction provider compatibility when OpenAI is unset", async () => {
  const pipeline = createProviderPipeline({
    env: {
      TRADEFLOW_EXTRACTION_PROVIDER_URL: "https://legacy-provider.test/extract",
      TRADEFLOW_EXTRACTION_PROVIDER_KEY: "legacy-key"
    },
    fetchImpl: async () =>
      createJsonResponse(200, {
        summary: "Legacy output",
        lineItems: [
          { description: "Labor", quantity: 1, unitPrice: 95 }
        ],
        recommendedFollowUp: "No follow-up needed.",
        customerMessage: "Done."
      })
  });

  const result = await pipeline.extract({
    job: makeJob(),
    transcript: "Labor took one hour."
  });

  assert.equal(result.meta.usedFallback, false);
  assert.equal(result.extraction.summary, "Legacy output");
  assert.equal(result.extraction.lineItems[0].total, 95);
});

