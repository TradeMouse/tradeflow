import test from "node:test";
import assert from "node:assert/strict";
import {
  HttpProviderRequestError,
  HttpStructuredExtractionProvider,
  HttpTranscriptionProvider
} from "../apps/web/src/infrastructure/http-provider-clients.js";

function createJsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

test("http transcription provider posts to backend with auth/org headers", async () => {
  const requests = [];
  const provider = new HttpTranscriptionProvider({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl: async (url, init = {}) => {
      requests.push({ url, init });
      return createJsonResponse(200, {
        transcript: "cleaned transcript",
        meta: {
          source: "provider",
          usedFallback: false
        }
      });
    }
  });

  const transcript = await provider.transcribe({
    transcript: "raw transcript"
  });

  assert.equal(transcript, "cleaned transcript");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://backend.test/api/providers/transcribe");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers.Authorization, "Bearer token-a");
  assert.equal(requests[0].init.headers["x-tradeflow-org"], "org-a");
});

test("http extraction provider unwraps extraction payload shape", async () => {
  const provider = new HttpStructuredExtractionProvider({
    baseUrl: "http://backend.test",
    authToken: "token-a",
    orgId: "org-a",
    fetchImpl: async () =>
      createJsonResponse(200, {
        extraction: {
          summary: "Completed faucet repair",
          lineItems: [
            { description: "Labor", quantity: 2, unitPrice: 95, total: 190 }
          ],
          recommendedFollowUp: "Check pressure",
          customerMessage: "Hi Sarah, this is complete."
        },
        meta: {
          source: "provider",
          usedFallback: false
        }
      })
  });

  const draft = await provider.extract({
    job: { id: "job-1" },
    transcript: "Labor took two hours."
  });

  assert.equal(draft.summary, "Completed faucet repair");
  assert.equal(draft.lineItems.length, 1);
});

test("http provider client throws typed error on non-2xx response", async () => {
  const provider = new HttpTranscriptionProvider({
    baseUrl: "http://backend.test",
    fetchImpl: async () => createJsonResponse(422, { error: "transcript is required" })
  });

  await assert.rejects(
    async () => provider.transcribe({ transcript: "" }),
    (error) => {
      assert.ok(error instanceof HttpProviderRequestError);
      assert.equal(error.status, 422);
      assert.match(error.message, /transcript is required/);
      return true;
    }
  );
});

