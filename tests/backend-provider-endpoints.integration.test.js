import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authHeaders, sessionHeaders, startBackend, wait } from "./helpers/backend-test-harness.js";
import {
  buildSensitiveFieldAadForTest,
  decryptSensitiveFieldForTest,
  encryptSensitiveFieldForTest
} from "./helpers/encryption-test-helpers.js";
import { makeBackendJob as makeJob, makeCustomerSignOff, makeWalUpsertEntry } from "./helpers/job-fixtures.js";

// The media upload route validates file signatures against the declared mimeType
// (magic-byte check), so fixtures need real-looking headers instead of arbitrary text.
function buildFakeJpegBase64(text) {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(text, "utf8")]).toString("base64");
}

function extractCustomerSignOffToken(signOffUrl) {
  return new URL(signOffUrl).searchParams.get("token");
}

function extractSmsConsentToken(consentUrl) {
  return new URL(consentUrl).searchParams.get("token");
}

function extractFirstHttpUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s]+/);
  return match ? new URL(match[0]) : null;
}

// Global `fetch` (undici) treats `Host` as a forbidden header and silently
// forces it to match the actual TCP connection, so it cannot be used to
// reproduce a spoofed-Host attack. node:http's low-level client has no such
// restriction and sends whatever header value is given.
function fetchWithRawHeaders(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    request.on("error", reject);
    if (body) {
      request.write(body);
    }
    request.end();
  });
}

function makeSentDelivery(recipient = "+15550006666") {
  return {
    channel: "sms",
    recipient,
    status: "sent",
    provider: "simulated",
    providerStatus: "sent",
    providerStatusCode: 200,
    providerMessageId: "sim_old_revision_delivery",
    firstAttemptAt: "2026-05-14T00:00:00.000Z",
    lastAttemptAt: "2026-05-14T00:00:00.000Z"
  };
}

function makeApprovedSmsConsent(requestedPhone, tokenHash = "sms-consent-token-hash") {
  return {
    tokenHash,
    issuedAt: "2026-05-14T00:00:00.000Z",
    expiresAt: "2026-05-21T00:00:00.000Z",
    status: "approved",
    requestedAt: "2026-05-14T00:00:00.000Z",
    approvedAt: "2026-05-14T00:05:00.000Z",
    approvedByName: "Alex Rivera",
    approvalNote: "Approved via SMS",
    note: "Approved via SMS",
    updatedAt: "2026-05-14T00:05:00.000Z",
    deliveryChannel: "sms",
    requestedPhone
  };
}

async function startTwilioCaptureServer({
  statusCode = 200,
  responseBody = { sid: "SM_CAPTURED_BY_TEST", status: "queued" }
} = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      requests.push({
        method: request.method,
        url: request.url,
        body: Buffer.concat(chunks).toString("utf8")
      });
      response.writeHead(statusCode, { "Content-Type": "application/json" });
      response.end(JSON.stringify(responseBody));
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}/2010-04-01/Accounts/AC1234567890/Messages.json`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test("provider endpoints require bearer auth", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-tradeflow-org": "org-demo"
      },
      body: JSON.stringify({ transcript: "hello" })
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Missing bearer token/);
  } finally {
    await backend.stop();
  }
});

test("provider endpoints deny cross-org access", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/api/providers/extract`, {
      method: "POST",
      headers: authHeaders({ token: "dev-local-token", orgId: "org-other" }),
      body: JSON.stringify({
        job: makeJob("job-org-check"),
        transcript: "Labor took one hour."
      })
    });

    assert.equal(response.status, 403);
    const body = await response.json();
    assert.match(body.error, /Cross-org access denied/);
  } finally {
    await backend.stop();
  }
});

test("auth sign-in creates session tokens and allows protected API access", async () => {
  const backend = await startBackend({
    seedJobs: [makeJob("job-session-signin")]
  });

  try {
    const signInResponse = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "dev-local-token",
        orgId: "org-demo"
      })
    });

    assert.equal(signInResponse.status, 200);
    const signInBody = await signInResponse.json();
    assert.equal(signInBody.session?.tokenType, "Bearer");
    assert.equal(typeof signInBody.session?.accessToken, "string");
    assert.equal(typeof signInBody.session?.refreshToken, "string");
    assert.equal(signInBody.session?.orgId, "org-demo");
    assert.equal(signInBody.session?.userId, "user-dev");
    assert.match(signInBody.session?.accessToken || "", /^sess_[a-f0-9]{48}$/);
    assert.match(signInBody.session?.refreshToken || "", /^sref_[a-f0-9]{48}$/);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: sessionHeaders({
        accessToken: signInBody.session.accessToken
      })
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    const ids = new Set((listBody.jobs || []).map((job) => job.id));
    assert.equal(ids.has("job-session-signin"), true);
  } finally {
    await backend.stop();
  }
});

test("auth sign-in rejects invalid access code and org mismatch", async () => {
  const backend = await startBackend();

  try {
    const invalidResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "definitely-invalid-code"
      })
    });
    assert.equal(invalidResponse.status, 401);
    const invalidBody = await invalidResponse.json();
    assert.match(invalidBody.error, /Invalid access code/);

    const crossOrgResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "dev-local-token",
        orgId: "org-other"
      })
    });
    assert.equal(crossOrgResponse.status, 403);
    const crossOrgBody = await crossOrgResponse.json();
    assert.match(crossOrgBody.error, /Cross-org access denied/);
  } finally {
    await backend.stop();
  }
});

test("auth refresh rotates session tokens and enforces token validity", async () => {
  const backend = await startBackend();

  try {
    const signInResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "dev-local-token",
        orgId: "org-demo"
      })
    });
    assert.equal(signInResponse.status, 200);
    const signInBody = await signInResponse.json();

    const refreshResponse = await fetch(`${backend.baseUrl}/api/auth/session/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        refreshToken: signInBody.session.refreshToken,
        orgId: "org-demo"
      })
    });
    assert.equal(refreshResponse.status, 200);
    const refreshBody = await refreshResponse.json();
    assert.notEqual(refreshBody.session?.accessToken, signInBody.session?.accessToken);
    assert.notEqual(refreshBody.session?.refreshToken, signInBody.session?.refreshToken);

    const oldAccessResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: sessionHeaders({
        accessToken: signInBody.session.accessToken
      })
    });
    assert.equal(oldAccessResponse.status, 401);
    const oldAccessBody = await oldAccessResponse.json();
    assert.match(oldAccessBody.error, /Invalid session token/);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: sessionHeaders({
        accessToken: refreshBody.session.accessToken
      })
    });
    assert.equal(listResponse.status, 200);

    const reusedRefreshResponse = await fetch(`${backend.baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        refreshToken: signInBody.session.refreshToken
      })
    });
    assert.equal(reusedRefreshResponse.status, 401);
    const reusedRefreshBody = await reusedRefreshResponse.json();
    assert.match(reusedRefreshBody.error, /Invalid refresh token/);
  } finally {
    await backend.stop();
  }
});

test("auth sign-in reuses active session for the same principal", async () => {
  const backend = await startBackend();

  try {
    const payload = {
      accessCode: "dev-local-token",
      orgId: "org-demo"
    };
    const firstResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    assert.equal(firstResponse.status, 200);
    const firstBody = await firstResponse.json();

    const secondResponse = await fetch(`${backend.baseUrl}/api/auth/session/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    assert.equal(secondResponse.status, 200);
    const secondBody = await secondResponse.json();

    assert.equal(secondBody.session?.accessToken, firstBody.session?.accessToken);
    assert.equal(secondBody.session?.refreshToken, firstBody.session?.refreshToken);
  } finally {
    await backend.stop();
  }
});

test("auth sign-in rotates an already-expired access token instead of reissuing it", async () => {
  const clockFile = join(tmpdir(), `tradeflow-auth-clock-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
  let clock = Date.parse("2026-05-24T12:00:00.000Z");
  await writeFile(clockFile, String(clock), "utf8");

  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_AUTH_SESSION_TTL_SECONDS: "1",
      TRADEFLOW_AUTH_REFRESH_TTL_SECONDS: "60",
      TRADEFLOW_AUTH_ALLOW_TEST_CLOCK: "true",
      TRADEFLOW_AUTH_CLOCK_FILE: clockFile,
      NODE_ENV: "test"
    }
  });

  try {
    const payload = {
      accessCode: "dev-local-token",
      orgId: "org-demo"
    };
    const firstResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    assert.equal(firstResponse.status, 200);
    const firstBody = await firstResponse.json();

    clock += 1_500;
    await writeFile(clockFile, String(clock), "utf8");

    const secondResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    assert.equal(secondResponse.status, 200);
    const secondBody = await secondResponse.json();

    // The refresh token identifies the same session and stays put...
    assert.equal(secondBody.session?.refreshToken, firstBody.session?.refreshToken);
    // ...but the access token must be freshly minted and not the expired one.
    assert.notEqual(secondBody.session?.accessToken, firstBody.session?.accessToken);
    assert.ok(new Date(secondBody.session?.expiresAt).getTime() > clock);

    const usableResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      headers: sessionHeaders({
        accessToken: secondBody.session.accessToken
      })
    });
    assert.equal(usableResponse.status, 200);
  } finally {
    await backend.stop();
  }
});

test("auth sign-in does not reuse sessions across colliding principal delimiters", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_AUTH_TOKENS: JSON.stringify({
        "victim-token": { orgId: "orgA", userId: "u::x" },
        "attacker-token": { orgId: "orgA::u", userId: "x" }
      })
    }
  });

  try {
    const victimSignInResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "victim-token",
        orgId: "orgA"
      })
    });
    assert.equal(victimSignInResponse.status, 200);
    const victimBody = await victimSignInResponse.json();

    const attackerSignInResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "attacker-token",
        orgId: "orgA::u"
      })
    });
    assert.equal(attackerSignInResponse.status, 200);
    const attackerBody = await attackerSignInResponse.json();

    assert.notEqual(attackerBody.session?.accessToken, victimBody.session?.accessToken);
    assert.notEqual(attackerBody.session?.refreshToken, victimBody.session?.refreshToken);
    assert.equal(attackerBody.session?.orgId, "orgA::u");
    assert.equal(attackerBody.session?.userId, "x");
  } finally {
    await backend.stop();
  }
});

test("auth session endpoints enforce org scope and expiration checks", async () => {
  const clockFile = join(tmpdir(), `tradeflow-auth-clock-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
  let clock = Date.parse("2026-05-24T12:00:00.000Z");
  await writeFile(clockFile, String(clock), "utf8");

  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_AUTH_SESSION_TTL_SECONDS: "1",
      TRADEFLOW_AUTH_REFRESH_TTL_SECONDS: "1",
      TRADEFLOW_AUTH_ALLOW_TEST_CLOCK: "true",
      TRADEFLOW_AUTH_CLOCK_FILE: clockFile,
      NODE_ENV: "test"
    }
  });

  try {
    const signInResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        accessCode: "dev-local-token",
        orgId: "org-demo"
      })
    });
    assert.equal(signInResponse.status, 200);
    const signInBody = await signInResponse.json();

    const crossOrgRefreshResponse = await fetch(`${backend.baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        refreshToken: signInBody.session.refreshToken,
        orgId: "org-other"
      })
    });
    assert.equal(crossOrgRefreshResponse.status, 403);
    const crossOrgRefreshBody = await crossOrgRefreshResponse.json();
    assert.match(crossOrgRefreshBody.error, /Cross-org access denied/);

    clock += 1_500;
    await writeFile(clockFile, String(clock), "utf8");

    const expiredAccessResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: sessionHeaders({
        accessToken: signInBody.session.accessToken
      })
    });
    assert.equal(expiredAccessResponse.status, 401);
    const expiredAccessBody = await expiredAccessResponse.json();
    assert.match(expiredAccessBody.error, /Session token expired|Invalid session token/);

    const expiredRefreshResponse = await fetch(`${backend.baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        refreshToken: signInBody.session.refreshToken
      })
    });
    assert.equal(expiredRefreshResponse.status, 401);
    const expiredRefreshBody = await expiredRefreshResponse.json();
    assert.match(expiredRefreshBody.error, /Invalid refresh token|Refresh token expired/);
  } finally {
    await backend.stop();
  }
});

test("media upload endpoint requires bearer auth", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/api/media`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-tradeflow-org": "org-demo"
      },
      body: JSON.stringify({
        imageBase64: "aGVsbG8=",
        mimeType: "image/jpeg",
        fileName: "capture.jpg"
      })
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Missing bearer token/);
  } finally {
    await backend.stop();
  }
});

test("media upload endpoint denies cross-org access", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/api/media`, {
      method: "POST",
      headers: authHeaders({ token: "dev-local-token", orgId: "org-other" }),
      body: JSON.stringify({
        imageBase64: "aGVsbG8=",
        mimeType: "image/jpeg",
        fileName: "capture.jpg"
      })
    });

    assert.equal(response.status, 403);
    const body = await response.json();
    assert.match(body.error, /Cross-org access denied/);
  } finally {
    await backend.stop();
  }
});

test("media upload endpoint persists media and returns backend reference URL", async () => {
  const backend = await startBackend();

  try {
    const uploadResponse = await fetch(`${backend.baseUrl}/api/media`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        imageBase64: buildFakeJpegBase64("hello"),
        mimeType: "image/jpeg",
        fileName: "capture.jpg",
        width: 640,
        height: 480
      })
    });

    assert.equal(uploadResponse.status, 200);
    const uploadBody = await uploadResponse.json();
    assert.equal(typeof uploadBody.media?.id, "string");
    assert.equal(uploadBody.media?.orgId, "org-demo");
    assert.equal(uploadBody.media?.mimeType, "image/jpeg");
    assert.equal(uploadBody.media?.fileName, "capture.jpg");
    assert.equal(uploadBody.media?.bytes, 8);
    assert.equal(uploadBody.media?.width, 640);
    assert.equal(uploadBody.media?.height, 480);
    assert.match(uploadBody.media?.url, /^http:\/\/127\.0\.0\.1:\d+\/api\/media\/org-demo\/[a-z0-9]+\.jpg$/i);

    const unauthMediaResponse = await fetch(uploadBody.media.url);
    assert.equal(unauthMediaResponse.status, 401);
    const unauthMediaBody = await unauthMediaResponse.json();
    assert.match(unauthMediaBody.error, /Missing bearer token/);

    const mediaResponse = await fetch(uploadBody.media.url, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(mediaResponse.status, 200);
    assert.equal(mediaResponse.headers.get("content-type"), "image/jpeg");
    assert.equal(mediaResponse.headers.get("x-content-type-options"), "nosniff");
    const mediaBuffer = Buffer.from(await mediaResponse.arrayBuffer());
    assert.equal(mediaBuffer.subarray(3).toString("utf8"), "hello");
  } finally {
    await backend.stop();
  }
});

test("CORS preflight advertises DELETE alongside the other supported methods", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/api/orgs/data`, {
      method: "OPTIONS"
    });
    assert.equal(response.status, 204);
    assert.equal(
      response.headers.get("access-control-allow-methods"),
      "GET, PUT, POST, DELETE, OPTIONS"
    );
  } finally {
    await backend.stop();
  }
});

test("malformed percent-encoding in a path segment returns 400, not 500", async () => {
  const backend = await startBackend();

  try {
    const jobLookup = await fetch(`${backend.baseUrl}/api/jobs/%ZZ`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(jobLookup.status, 400);
    const jobLookupBody = await jobLookup.json();
    assert.match(jobLookupBody.error, /malformed/i);

    const jobSend = await fetch(`${backend.baseUrl}/api/jobs/%ZZ/send`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ channel: "sms", recipient: "+15550001111", message: "hi" })
    });
    assert.equal(jobSend.status, 400);

    const jobDeposit = await fetch(`${backend.baseUrl}/api/jobs/%ZZ/deposit`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({})
    });
    assert.equal(jobDeposit.status, 400);

    const mediaRead = await fetch(`${backend.baseUrl}/api/media/org-demo/%ZZ`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(mediaRead.status, 400);
  } finally {
    await backend.stop();
  }
});

test("org data purge endpoint clears current org jobs and media", async () => {
  const backend = await startBackend({
    seedJobs: [makeJob("job-org-purge")]
  });

  try {
    const uploadResponse = await fetch(`${backend.baseUrl}/api/media`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        imageBase64: buildFakeJpegBase64("purge me"),
        mimeType: "image/jpeg",
        fileName: "purge.jpg",
        width: 320,
        height: 240
      })
    });
    assert.equal(uploadResponse.status, 200);
    const uploadBody = await uploadResponse.json();
    assert.ok(uploadBody.media?.url);

    const purgeResponse = await fetch(`${backend.baseUrl}/api/orgs/data`, {
      method: "DELETE",
      headers: authHeaders()
    });
    assert.equal(purgeResponse.status, 200);
    const purgeBody = await purgeResponse.json();
    assert.equal(purgeBody.ok, true);
    assert.equal(purgeBody.deletedCount >= 1, true);
    assert.equal(purgeBody.mediaRemovedCount >= 1, true);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    assert.equal((listBody.jobs || []).length, 0);

    const mediaResponse = await fetch(uploadBody.media.url, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(mediaResponse.status, 404);
  } finally {
    await backend.stop();
  }
});

test("org data retention endpoint clears current org jobs and media", async () => {
  const backend = await startBackend({
    seedJobs: [makeJob("job-org-retention")]
  });

  try {
    const uploadResponse = await fetch(`${backend.baseUrl}/api/media`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        imageBase64: buildFakeJpegBase64("retention me"),
        mimeType: "image/jpeg",
        fileName: "retention.jpg",
        width: 320,
        height: 240
      })
    });
    assert.equal(uploadResponse.status, 200);
    const uploadBody = await uploadResponse.json();
    assert.ok(uploadBody.media?.url);

    const purgeResponse = await fetch(`${backend.baseUrl}/api/orgs/data/retention`, {
      method: "POST",
      headers: authHeaders()
    });
    assert.equal(purgeResponse.status, 200);
    const purgeBody = await purgeResponse.json();
    assert.equal(purgeBody.ok, true);
    assert.equal(purgeBody.mode, "retention");
    assert.equal(purgeBody.deletedCount >= 1, true);
    assert.equal(purgeBody.mediaRemovedCount >= 1, true);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    assert.equal((listBody.jobs || []).length, 0);

    const mediaResponse = await fetch(uploadBody.media.url, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(mediaResponse.status, 404);
  } finally {
    await backend.stop();
  }
});

test("send endpoint requires bearer auth", async () => {
  const backend = await startBackend({
    seedJobs: [makeJob("job-send-auth", { status: "approved" })]
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/job-send-auth/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-tradeflow-org": "org-demo"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550001111",
        message: "Ready for approval."
      })
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Missing bearer token/);
  } finally {
    await backend.stop();
  }
});

test("send endpoint denies cross-org access", async () => {
  const backend = await startBackend({
    seedJobs: [makeJob("job-send-cross-org", { status: "approved" })]
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/job-send-cross-org/send`, {
      method: "POST",
      headers: authHeaders({ token: "dev-local-token", orgId: "org-other" }),
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550002222",
        message: "Your estimate is available."
      })
    });

    assert.equal(response.status, 403);
    const body = await response.json();
    assert.match(body.error, /Cross-org access denied/);
  } finally {
    await backend.stop();
  }
});

test("send endpoint rejects send attempts for jobs that are not approved", async () => {
  const job = makeJob("job-send-not-approved", { status: "draft" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550002222",
        message: "This should be blocked before approval."
      })
    });

    assert.equal(response.status, 409);
    const body = await response.json();
    assert.match(body.error, /must be approved/i);

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.status, "draft");
    assert.equal(findBody.job?.delivery, null);
  } finally {
    await backend.stop();
  }
});

test("send endpoint blocks before provider delivery when strict persistence is degraded", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const twilio = await startTwilioCaptureServer();
  const job = makeJob("job-send-persistence-degraded", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Ready to send",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile: join(tempDir, "jobs.json")
    },
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE: "true",
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal",
      TRADEFLOW_BACKEND_STORAGE_LOG_FILE: tempDir,
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: twilio.url
    }
  });

  try {
    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    assert.equal(listBody.jobs?.[0]?.id, job.id);
    assert.equal(listBody.persistence?.persisted, false);
    assert.equal(listBody.persistence?.reason, "wal_file_read_failed");
    assert.equal(typeof listBody.persistence?.detail, "string");
    assert.equal(listBody.persistence.detail.length > 0, true);

    const response = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "degraded-persistence-send-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: "Estimate ready."
      })
    });

    assert.equal(response.status, 503);
    const body = await response.json();
    assert.match(body.error, /blocked before delivery/i);
    assert.equal(body.persistence?.persisted, false);
    assert.equal(body.persistence?.reason, "wal_file_read_failed");
    assert.equal(typeof body.persistence?.detail, "string");
    assert.equal(body.persistence.detail.length > 0, true);
    assert.equal(twilio.requests.length, 0);
  } finally {
    await backend.stop();
    await twilio.close();
  }
});

test("estimate revisions can reopen sent jobs and resend signed-off jobs", async () => {
  const sentJob = makeJob("job-revision-save", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Original sent scope",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }],
    delivery: makeSentDelivery("+15550006666"),
    smsConsent: makeApprovedSmsConsent("+15550006666", "sent-revision-sms-consent-hash"),
    customerSignOff: makeCustomerSignOff({
      tokenHash: "sent-revision-token-hash",
      status: "pending"
    })
  });
  const signedOffJob = makeJob("job-revision-resend", {
    status: "customer_signed_off",
    customer: { name: "Jordan Lee", phone: "+15550007777", address: "12 Maple Road" },
    tradeType: "estimate",
    summary: "Original signed-off scope",
    lineItems: [{ description: "Repair", quantity: 1, unitPrice: 145, total: 145 }],
    delivery: makeSentDelivery("+15550007777"),
    smsConsent: makeApprovedSmsConsent("+15550007777", "signed-off-revision-sms-consent-hash"),
    customerSignOff: makeCustomerSignOff({
      tokenHash: "signed-off-revision-token-hash",
      status: "approved",
      approvedAt: "2026-05-14T00:05:00.000Z",
      signedOffAt: "2026-05-14T00:05:00.000Z",
      approvedByName: "Jordan Lee",
      approvalNote: "Approved original estimate."
    }),
    smsConsent: {
      tokenHash: "signed-off-sms-consent-token-hash",
      issuedAt: "2026-05-14T00:00:00.000Z",
      expiresAt: "2026-05-21T00:00:00.000Z",
      status: "approved",
      requestedAt: "2026-05-14T00:00:00.000Z",
      approvedAt: "2026-05-14T00:05:00.000Z",
      approvedByName: "Jordan Lee",
      approvalNote: "Approved original estimate.",
      note: "Approved original estimate.",
      updatedAt: "2026-05-14T00:05:00.000Z",
      deliveryChannel: "sms",
      requestedPhone: "+15550007777"
    }
  });
  const backend = await startBackend({
    seedJobs: [sentJob, signedOffJob],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000"
    }
  });

  try {
    const saveRevisionResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(sentJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({
        ...sentJob,
        status: "ready_for_review",
        summary: "Updated sent estimate scope",
        delivery: null,
        customerSignOff: null
      })
    });

    assert.equal(saveRevisionResponse.status, 200);
    const saveRevisionBody = await saveRevisionResponse.json();
    assert.equal(saveRevisionBody.job?.status, "ready_for_review");
    assert.equal(saveRevisionBody.job?.summary, "Updated sent estimate scope");
    assert.equal(saveRevisionBody.job?.delivery, null);
    assert.equal(saveRevisionBody.job?.customerSignOff, null);

    const approveRevisionResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(signedOffJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({
        ...signedOffJob,
        status: "approved",
        summary: "Updated signed-off estimate scope",
        delivery: null,
        customerSignOff: null
      })
    });

    assert.equal(approveRevisionResponse.status, 200);
    const approveRevisionBody = await approveRevisionResponse.json();
    assert.equal(approveRevisionBody.job?.status, "approved");
    assert.equal(approveRevisionBody.job?.summary, "Updated signed-off estimate scope");
    assert.equal(approveRevisionBody.job?.delivery, null);
    assert.equal(approveRevisionBody.job?.customerSignOff, null);

    const resendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(signedOffJob.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "revision-resend-key-1"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550007777",
        message: "Updated estimate is ready."
      })
    });

    assert.equal(resendResponse.status, 200);
    const resendBody = await resendResponse.json();
    assert.equal(resendBody.delivery?.status, "sent");
    assert.equal(resendBody.delivery?.message, "Updated estimate is ready.");
    assert.equal(resendBody.job?.customerSignOff?.status, "pending");
    assert.match(resendBody.job?.customerSignOff?.signOffUrl || "", /^https:\/\/customer\.tradeflow\.test\/signoff\?token=/);
    assert.notEqual(resendBody.job?.customerSignOff?.tokenHash, signedOffJob.customerSignOff.tokenHash);
  } finally {
    await backend.stop();
  }
});

test("send endpoint persists sms consent request metadata on the job record", async () => {
  const job = makeJob("job-send-happy-path", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "555-0101", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 },
      { description: "Parts and materials", quantity: 1, unitPrice: 28.5, total: 28.5 }
    ],
    recommendedFollowUp: "Check pressure next visit",
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000"
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "send-happy-key-1"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550003333",
        message: ""
      })
    });

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.idempotency?.key, "send-happy-key-1");
    assert.equal(body.idempotency?.replayed, false);
    assert.equal(body.delivery?.channel, "sms");
    assert.equal(body.delivery?.recipient, "+15550003333");
    assert.equal(body.delivery?.status, "pending_consent");
    assert.equal(body.delivery?.attemptCount, 1);
    assert.equal(Array.isArray(body.delivery?.attempts), true);
    assert.equal(body.delivery?.attempts?.length, 1);
    assert.equal(body.delivery?.provider, "simulated");
    assert.equal(body.delivery?.providerStatusCode, 200);
    assert.equal(body.delivery?.providerStatus, "sent");
    assert.match(body.delivery?.providerMessageId || "", /^sim_/);
    assert.equal(body.delivery?.attempts?.[0]?.idempotencyKey, "send-happy-key-1");
    assert.equal(body.delivery?.attempts?.[0]?.provider, "simulated");
    assert.match(body.delivery?.message || "", /TradeFlow text consent needed for Alex Rivera\./);
    assert.match(body.delivery?.message || "", /Review and consent here:/);
    assert.equal(body.smsConsent?.status, "requested");
    assert.equal(body.smsConsent?.requestedPhone, "+15550003333");
    assert.equal(body.job?.customerSignOff, null);
    assert.equal(body.persistence?.persisted, true);

    const consentUrl = extractFirstHttpUrl(body.delivery?.message || "");
    assert.ok(consentUrl);
    assert.equal(consentUrl?.pathname, "/sms-consent");
    assert.equal(consentUrl?.searchParams.get("api"), `${backend.baseUrl}/api/sms-consents`);
    assert.equal(extractSmsConsentToken(consentUrl?.toString() || "")?.length > 0, true);

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.delivery?.attemptCount, 1);
    assert.equal(findBody.job?.delivery?.attempts?.length, 1);
    assert.equal(findBody.job?.delivery?.idempotencyKey, "send-happy-key-1");
    assert.equal(findBody.job?.delivery?.status, "pending_consent");
    assert.match(findBody.job?.delivery?.message || "", /TradeFlow text consent needed for Alex Rivera\./);
    assert.equal(findBody.job?.smsConsent?.status, "requested");
    assert.equal(findBody.job?.smsConsent?.requestedPhone, "+15550003333");
    assert.equal(findBody.job?.customerSignOff, null);

    const storeText = await readFile(backend.workspace.dataFile, "utf8");
    const storedStore = JSON.parse(storeText);
    const storedJob = (storedStore.jobs || []).find((entry) => entry?.job?.id === job.id);
    assert.ok(storedJob);
    assert.equal(storedJob.job?.smsConsent?.status, "requested");
    assert.equal(storedJob.job?.smsConsent?.requestedPhone, "+15550003333");
    assert.equal(storedJob.job?.customerSignOff, null);
  } finally {
    await backend.stop();
  }
});

test("send endpoint persists multi-target delivery metadata on the job record", async () => {
  const job = makeJob("job-send-multi-target", {
    status: "approved",
    customer: {
      name: "Jordan Smith",
      phone: "+15550003333",
      email: "customer@example.com",
      address: "10 Oak Street"
    },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 },
      { description: "Parts and materials", quantity: 1, unitPrice: 28.5, total: 28.5 }
    ],
    recommendedFollowUp: "Check pressure next visit",
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000"
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "send-multi-key-1"
      },
      body: JSON.stringify({
        deliveries: [
          {
            channel: "sms",
            recipient: "+15550003333"
          },
          {
            channel: "email",
            recipient: "customer@example.com"
          }
        ],
        message: ""
      })
    });

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.idempotency?.key, "send-multi-key-1");
    assert.equal(body.delivery?.channel, "multi");
    assert.equal(body.delivery?.targetCount, 2);
    assert.equal(Array.isArray(body.delivery?.targets), true);
    assert.equal(body.delivery?.targets?.length, 2);
    assert.equal(body.delivery?.targets?.[0]?.channel, "sms");
    assert.equal(body.delivery?.targets?.[1]?.channel, "email");
    assert.equal(body.delivery?.attemptCount, 1);
    assert.equal(body.delivery?.attempts?.length, 1);
    assert.equal(body.delivery?.attempts?.[0]?.targets?.length, 2);
    assert.equal(body.delivery?.status, "partial");
    assert.equal(body.delivery?.targets?.[0]?.status, "pending_consent");
    assert.equal(body.delivery?.targets?.[1]?.status, "sent");
    assert.equal(body.smsConsent?.status, "requested");
    assert.equal(body.job?.customerSignOff?.status, "pending");
    assert.match(body.job?.customerSignOff?.signOffUrl || "", /^https:\/\/customer\.tradeflow\.test\/signoff\?token=/);
    assert.equal(body.persistence?.persisted, true);

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.delivery?.channel, "multi");
    assert.equal(findBody.job?.delivery?.targetCount, 2);
    assert.equal(findBody.job?.delivery?.targets?.length, 2);
    assert.equal(findBody.job?.delivery?.attempts?.length, 1);
  } finally {
    await backend.stop();
  }
});

test("approved sms consent falls back to the public signoff page route when no explicit base url is configured", async () => {
  const job = makeJob("job-send-fallback-signoff", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "555-0101", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [
      { description: "Labor", quantity: 1.5, unitPrice: 95, total: 142.5 },
      { description: "Parts and materials", quantity: 1, unitPrice: 28.5, total: 28.5 }
    ],
    recommendedFollowUp: "Check pressure next visit",
    smsConsent: makeApprovedSmsConsent("+15550003333", "send-fallback-sms-consent-hash")
  });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "send-fallback-key-1"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550003333",
        message: ""
      })
    });

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.delivery?.status, "sent");
    assert.equal(body.smsConsent?.status, "approved");
    assert.match(body.job?.customerSignOff?.signOffUrl || "", /^http:\/\/127\.0\.0\.1:\d+\/signoff\?token=/);
    assert.equal(
      new URL(body.job?.customerSignOff?.signOffUrl || "").searchParams.get("api"),
      `${backend.baseUrl}/api/customer-signoffs`
    );

    const pageResponse = await fetch(body.job?.customerSignOff?.signOffUrl || "");
    assert.equal(pageResponse.status, 200);
    assert.match(pageResponse.headers.get("content-type") || "", /text\/html/);
    const pageHtml = await pageResponse.text();
    assert.match(pageHtml, /Review and approve/);
    assert.match(pageHtml, /tradeflow-mark\.svg/);

    const scriptResponse = await fetch(`${backend.baseUrl}/src/signoff.js`);
    assert.equal(scriptResponse.status, 200);
    assert.match(scriptResponse.headers.get("content-type") || "", /javascript/);
    assert.match(await scriptResponse.text(), /api\/customer-signoffs/);
  } finally {
    await backend.stop();
  }
});

test("send endpoint does not let a spoofed Host/X-Forwarded-Proto header steer the customer-facing sign-off link", async () => {
  const job = makeJob("job-send-spoofed-host", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "555-0101", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const payload = JSON.stringify({
      channel: "email",
      recipient: "customer@example.com",
      message: ""
    });
    const response = await fetchWithRawHeaders(
      `${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`,
      {
        method: "POST",
        headers: {
          ...authHeaders(),
          "Content-Length": Buffer.byteLength(payload),
          "Idempotency-Key": "spoofed-host-send-key",
          Host: "evil.example",
          "X-Forwarded-Proto": "https"
        },
        body: payload
      }
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.text);
    const signOffUrl = body.job?.customerSignOff?.signOffUrl || "";
    assert.ok(signOffUrl, "Expected a sign-off url to be minted");
    assert.equal(signOffUrl.includes("evil.example"), false);
    assert.match(signOffUrl, /^https:\/\/localhost\/signoff\?token=/);
    assert.equal(new URL(signOffUrl).searchParams.get("api"), "https://localhost/api/customer-signoffs");
  } finally {
    await backend.stop();
  }
});

test("send endpoint trusts an explicitly allowlisted Host for the sign-off link origin", async () => {
  const job = makeJob("job-send-trusted-host", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "555-0101", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Completed faucet repair",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_BACKEND_TRUSTED_REQUEST_HOSTS: "www.tradeflow-llc.com"
    }
  });

  try {
    const payload = JSON.stringify({
      channel: "email",
      recipient: "customer@example.com",
      message: ""
    });
    const response = await fetchWithRawHeaders(
      `${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`,
      {
        method: "POST",
        headers: {
          ...authHeaders(),
          "Content-Length": Buffer.byteLength(payload),
          "Idempotency-Key": "trusted-host-send-key",
          Host: "www.tradeflow-llc.com",
          "X-Forwarded-Proto": "https"
        },
        body: payload
      }
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.text);
    const signOffUrl = body.job?.customerSignOff?.signOffUrl || "";
    assert.match(signOffUrl, /^https:\/\/www\.tradeflow-llc\.com\/signoff\?token=/);
  } finally {
    await backend.stop();
  }
});

test("non-health routes share a per-client API rate limit; health checks do not", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_API_RATE_LIMIT_REQUESTS: "2",
      TRADEFLOW_API_RATE_LIMIT_WINDOW_MS: "60000"
    }
  });

  try {
    const healthStatuses = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(`${backend.baseUrl}/health`);
      healthStatuses.push(response.status);
    }
    assert.deepEqual(healthStatuses, [200, 200, 200]);

    const jobStatuses = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(`${backend.baseUrl}/api/jobs`);
      jobStatuses.push(response.status);
    }
    // Unauthenticated job reads are rejected, but the first two still reach
    // auth. The third is cut off before that, and a different route from the
    // same client (sign-in) shares the bucket.
    assert.deepEqual(jobStatuses, [401, 401, 429]);

    const signInResponse = await fetch(`${backend.baseUrl}/api/auth/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(signInResponse.status, 429);

    const pageResponse = await fetch(`${backend.baseUrl}/signoff`);
    assert.equal(pageResponse.status, 429);
  } finally {
    await backend.stop();
  }
});

test("public unauthenticated routes are rate limited per client", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PUBLIC_RATE_LIMIT_REQUESTS: "3",
      TRADEFLOW_PUBLIC_RATE_LIMIT_WINDOW_MS: "60000"
    }
  });

  try {
    const statuses = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`${backend.baseUrl}/api/sms-consents?token=missing-token`);
      statuses.push(response.status);
    }

    // The first 3 requests reach the real handler (and 404, since the token
    // doesn't exist); the rest are rejected before ever touching the store.
    assert.deepEqual(statuses, [404, 404, 404, 429, 429]);

    // A completely different, authenticated route is unaffected by the
    // public-route limiter.
    const healthResponse = await fetch(`${backend.baseUrl}/health`);
    assert.equal(healthResponse.status, 200);
  } finally {
    await backend.stop();
  }
});

test("sms consent page is served by backend", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/sms-consent`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /text\/html/);

    const text = await response.text();
    assert.match(text, /Approve texts for this job/);
    assert.match(text, /Text message sign-up/);
    assert.match(text, /tradeflow-mark\.svg/);
  } finally {
    await backend.stop();
  }
});

test("first sms to a phone number requests consent, then sends the estimate after approval", async () => {
  const twilio = await startTwilioCaptureServer();
  const firstJob = makeJob("job-consent-first", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "First estimate ready",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const secondJob = makeJob("job-consent-second", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "Second estimate ready",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    seedJobs: [firstJob, secondJob],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000",
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: twilio.url,
      TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL: "https://tradeflow.test/sms-consent",
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const firstResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(firstJob.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "sms-consent-first-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: ""
      })
    });

    assert.equal(firstResponse.status, 200);
    const firstResponseBody = await firstResponse.json();
    assert.equal(firstResponseBody.delivery?.status, "pending_consent");
    assert.equal(firstResponseBody.smsConsent?.status, "requested");
    assert.equal(firstResponseBody.smsConsent?.requestedPhone, "+15550006666");
    assert.equal(firstResponseBody.job?.delivery?.status, "pending_consent");
    assert.equal(firstResponseBody.job?.smsConsent?.status, "requested");
    assert.equal(firstResponseBody.job?.customerSignOff, null);
    assert.equal(twilio.requests.length, 1);
    const firstBody = new URLSearchParams(twilio.requests[0].body).get("Body") || "";
    assert.match(firstBody, /TradeFlow text consent needed for Alex Rivera\./);
    assert.match(firstBody, /Review and consent here: https:\/\/tradeflow\.test\/sms-consent\?/);
    const consentUrlMatch = firstBody.match(/https:\/\/tradeflow\.test\/sms-consent\?[^\s]+/);
    assert.ok(consentUrlMatch);
    const consentUrl = new URL(consentUrlMatch[0]);
    assert.equal(consentUrl.pathname, "/sms-consent");
    assert.equal(consentUrl.searchParams.get("api"), `${backend.baseUrl}/api/sms-consents`);
    const consentToken = extractSmsConsentToken(consentUrl.toString());

    const approvalResponse = await fetch(`${backend.baseUrl}/api/sms-consents?token=${encodeURIComponent(consentToken || "")}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approvedByName: "Alex Rivera",
        mobile: "+15550006666",
        approvalNote: "Approved via SMS"
      })
    });

    const approvalResponseText = await approvalResponse.text();
    assert.equal(approvalResponse.status, 200, approvalResponseText);
    const approvalBody = JSON.parse(approvalResponseText);
    assert.equal(approvalBody.smsConsent?.status, "approved");
    assert.equal(approvalBody.delivery?.status, "sent");
    assert.equal(approvalBody.customerSignOff?.status, "pending");
    assert.match(approvalBody.customerSignOff?.signOffUrl || "", /^https:\/\/customer\.tradeflow\.test\/signoff\?token=/);
    assert.equal(twilio.requests.length, 2);
    const approvalSmsBody = new URLSearchParams(twilio.requests[1].body).get("Body") || "";
    assert.match(approvalSmsBody, /Tradeflow estimate for Alex Rivera/);
    assert.match(approvalSmsBody, /Review and sign off: https:\/\/customer\.tradeflow\.test\/signoff\?token=/);
    assert.equal(approvalSmsBody.includes("TradeFlow text consent needed for Alex Rivera."), false);

    const secondResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(secondJob.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "sms-consent-second-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: ""
      })
    });

    assert.equal(secondResponse.status, 200);
    const secondResponseBody = await secondResponse.json();
    assert.equal(secondResponseBody.delivery?.status, "sent");
    assert.equal(secondResponseBody.smsConsent, null);
    assert.equal(twilio.requests.length, 3);
    const secondBody = new URLSearchParams(twilio.requests[2].body).get("Body") || "";
    assert.match(secondBody, /Tradeflow estimate for Alex Rivera/);
    assert.match(secondBody, /Review and sign off: https:\/\/customer\.tradeflow\.test\/signoff\?token=/);
    assert.equal(secondBody.includes("TradeFlow text consent needed for Alex Rivera."), false);
  } finally {
    await backend.stop();
    await twilio.close();
  }
});

test("send endpoint returns provider rejection status when Twilio rejects first-time sms consent", async () => {
  const twilio = await startTwilioCaptureServer({
    statusCode: 400,
    responseBody: {
      code: 63018,
      message: "Campaign rejected for unverified opt-in"
    }
  });
  const job = makeJob("job-consent-rejected", {
    status: "approved",
    customer: { name: "Alex Rivera", phone: "+15550006666", address: "10 Oak Street" },
    tradeType: "estimate",
    summary: "First estimate ready",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 95, total: 95 }]
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000",
      TRADEFLOW_SMS_TWILIO_ACCOUNT_SID: "AC1234567890",
      TRADEFLOW_SMS_TWILIO_AUTH_TOKEN: "twilio-secret",
      TRADEFLOW_SMS_TWILIO_FROM_NUMBER: "+15551234567",
      TRADEFLOW_SMS_TWILIO_URL: twilio.url,
      TRADEFLOW_SMS_CONSENT_PAGE_BASE_URL: "https://tradeflow.test/sms-consent",
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "sms-consent-rejected-key"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15550006666",
        message: ""
      })
    });

    assert.equal(response.status, 400);
    const body = await response.json();
    assert.match(body.error || "", /Campaign rejected for unverified opt-in/);
    assert.equal(body.delivery?.status, "failed");
    assert.equal(body.delivery?.providerStatusCode, 400);
    assert.equal(body.smsConsent?.status, "requested");
    assert.equal(body.job?.delivery?.status, "failed");
    assert.equal(body.job?.smsConsent?.status, "requested");
    assert.equal(twilio.requests.length, 1);
  } finally {
    await backend.stop();
    await twilio.close();
  }
});

test("send endpoint replays first-time sms consent requests for repeated requests with the same key", async () => {
  const job = makeJob("job-send-idempotent", { status: "approved" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const firstResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        idempotencyKey: "send-dup-key-1",
        channel: "sms",
        recipient: "+15550004444",
        message: "First send body should win."
      })
    });

    assert.equal(firstResponse.status, 200);
    const firstBody = await firstResponse.json();
    assert.equal(firstBody.idempotency?.key, "send-dup-key-1");
    assert.equal(firstBody.idempotency?.replayed, false);
    assert.equal(firstBody.delivery?.attemptCount, 1);
    assert.equal(firstBody.delivery?.attempts?.length, 1);
    assert.equal(firstBody.delivery?.status, "pending_consent");
    assert.match(firstBody.delivery?.message || "", /TradeFlow text consent needed for Seed Customer\./);
    assert.equal(firstBody.job?.smsConsent?.status, "requested");
    const firstAttemptId = firstBody.delivery?.attempts?.[0]?.attemptId;
    assert.equal(typeof firstAttemptId, "string");

    const replayResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "send-dup-key-1"
      },
      body: JSON.stringify({
        channel: "email",
        recipient: "customer@example.com",
        message: "Second body should not create a new send attempt."
      })
    });

    assert.equal(replayResponse.status, 200);
    const replayBody = await replayResponse.json();
    assert.equal(replayBody.idempotency?.key, "send-dup-key-1");
    assert.equal(replayBody.idempotency?.replayed, true);
    assert.equal(replayBody.delivery?.attemptCount, 1);
    assert.equal(replayBody.delivery?.attempts?.length, 1);
    assert.equal(replayBody.delivery?.attempts?.[0]?.attemptId, firstAttemptId);
    assert.equal(replayBody.delivery?.provider, "simulated");
    assert.equal(replayBody.delivery?.providerStatusCode, 200);
    assert.equal(replayBody.delivery?.channel, "sms");
    assert.equal(replayBody.delivery?.recipient, "+15550004444");
    assert.equal(replayBody.delivery?.status, "pending_consent");
    assert.match(replayBody.delivery?.message || "", /TradeFlow text consent needed for Seed Customer\./);
    assert.equal(replayBody.job?.smsConsent?.status, "requested");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.delivery?.attemptCount, 1);
    assert.equal(findBody.job?.delivery?.attempts?.length, 1);
    assert.equal(findBody.job?.delivery?.status, "pending_consent");
    assert.match(findBody.job?.delivery?.message || "", /TradeFlow text consent needed for Seed Customer\./);
    assert.equal(findBody.job?.smsConsent?.status, "requested");
  } finally {
    await backend.stop();
  }
});

test("public customer sign-off lookup and approval persist approval metadata", async () => {
  const job = makeJob("job-public-signoff", {
    status: "approved",
    customer: { name: "Jordan Lee", phone: "555-0102", address: "12 Maple Road" },
    tradeType: "estimate",
    summary: "Replace the faucet cartridge",
    lineItems: [
      { description: "Cartridge", quantity: 1, unitPrice: 45, total: 45 },
      { description: "Labor", quantity: 1, unitPrice: 110, total: 110 }
    ],
    recommendedFollowUp: "Schedule a quick pressure check",
    smsConsent: makeApprovedSmsConsent("+15550005555", "public-signoff-sms-consent-hash")
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "public-signoff-send-key"
      },
      body: JSON.stringify({
        channel: "email",
        recipient: "customer@example.com",
        message: ""
      })
    });
    assert.equal(sendResponse.status, 200);
    const sendBody = await sendResponse.json();
    const token = extractCustomerSignOffToken(sendBody.job?.customerSignOff?.signOffUrl || "");
    assert.equal(typeof token, "string");
    assert.equal(token.length > 0, true);

    const lookupResponse = await fetch(`${backend.baseUrl}/api/public/customer-signoffs/${encodeURIComponent(token)}`);
    assert.equal(lookupResponse.status, 200);
    const lookupBody = await lookupResponse.json();
    assert.equal(lookupBody.estimate?.customerName, "Jordan Lee");
    assert.equal(lookupBody.estimate?.tradeType, "estimate");
    assert.equal(lookupBody.estimate?.total, 155);
    assert.equal(lookupBody.customerSignOff?.status, "viewed");
    assert.equal(lookupBody.customerSignOff?.approvedAt, "");
    assert.equal(lookupBody.customerSignOff?.approvalNote, "");
    assert.equal("tokenHash" in lookupBody.customerSignOff, false);

    const approvalResponse = await fetch(`${backend.baseUrl}/api/public/customer-signoffs/${encodeURIComponent(token)}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approvalNote: "Looks good to me"
      })
    });
    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    assert.equal(approvalBody.customerSignOff?.status, "approved");
    assert.equal(approvalBody.customerSignOff?.approvalNote, "Looks good to me");
    assert.equal(approvalBody.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(typeof approvalBody.customerSignOff?.approvedAt, "string");
    assert.equal(approvalBody.estimate?.customerName, "Jordan Lee");

    const replayResponse = await fetch(`${backend.baseUrl}/api/public/customer-signoffs/${encodeURIComponent(token)}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approvalNote: "Second approval should be rejected"
      })
    });
    assert.equal(replayResponse.status, 409);
    const replayBody = await replayResponse.json();
    assert.match(replayBody.error, /already completed/i);

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.status, "customer_signed_off");
    assert.equal(findBody.job?.customerSignOff?.status, "approved");
    assert.equal(findBody.job?.customerSignOff?.approvalNote, "Looks good to me");
    assert.equal(findBody.job?.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(findBody.job?.delivery?.message, "");
  } finally {
    await backend.stop();
  }
});

test("public customer sign-off query route supports customer-page lookup and approval", async () => {
  const job = makeJob("job-public-signoff-query", {
    status: "approved",
    customer: { name: "Jordan Lee", phone: "555-0102", address: "12 Maple Road" },
    tradeType: "estimate",
    summary: "Replace the faucet cartridge",
    lineItems: [
      { description: "Cartridge", quantity: 1, unitPrice: 45, total: 45 },
      { description: "Labor", quantity: 1, unitPrice: 110, total: 110 }
    ],
    recommendedFollowUp: "Schedule a quick pressure check",
    smsConsent: makeApprovedSmsConsent("+15550005555", "public-signoff-query-sms-consent-hash")
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "public-signoff-query-send-key"
      },
      body: JSON.stringify({
        channel: "email",
        recipient: "customer@example.com",
        message: ""
      })
    });
    assert.equal(sendResponse.status, 200);
    const sendBody = await sendResponse.json();
    const signOffUrl = sendBody.job?.customerSignOff?.signOffUrl || "";
    const token = extractCustomerSignOffToken(signOffUrl);
    assert.equal(typeof token, "string");
    assert.equal(token.length > 0, true);
    assert.equal(new URL(signOffUrl).searchParams.get("api"), `${backend.baseUrl}/api/customer-signoffs`);

    const lookupResponse = await fetch(
      `${backend.baseUrl}/api/customer-signoffs?token=${encodeURIComponent(token)}`
    );
    assert.equal(lookupResponse.status, 200);
    const lookupBody = await lookupResponse.json();
    assert.equal(lookupBody.estimate?.customerName, "Jordan Lee");
    assert.equal(lookupBody.customerSignOff?.status, "viewed");
    assert.equal(typeof lookupBody.customerSignOff?.viewedAt, "string");
    assert.equal(lookupBody.customerSignOff?.viewedAt.length > 0, true);
    assert.equal(lookupBody.customerSignOff?.note, "");

    const approvalResponse = await fetch(
      `${backend.baseUrl}/api/customer-signoffs?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          approvalNote: "Looks good to me"
        })
      }
    );
    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    assert.equal(approvalBody.customerSignOff?.status, "approved");
    assert.equal(approvalBody.customerSignOff?.note, "Looks good to me");
    assert.equal(approvalBody.customerSignOff?.approvalNote, "Looks good to me");
    assert.equal(approvalBody.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(typeof approvalBody.customerSignOff?.signedOffAt, "string");
    assert.equal(approvalBody.estimate?.customerName, "Jordan Lee");

    const replayResponse = await fetch(
      `${backend.baseUrl}/api/customer-signoffs?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          approvalNote: "Second approval should be rejected"
        })
      }
    );
    assert.equal(replayResponse.status, 409);
    const replayBody = await replayResponse.json();
    assert.match(replayBody.error, /already completed/i);

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.status, "customer_signed_off");
    assert.equal(findBody.job?.customerSignOff?.status, "approved");
    assert.equal(findBody.job?.customerSignOff?.approvalNote, "Looks good to me");
    assert.equal(findBody.job?.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(findBody.job?.delivery?.message, "");
  } finally {
    await backend.stop();
  }
});

test("public customer sign-off query route accepts legacy note payload from customer page", async () => {
  const job = makeJob("job-public-signoff-note", {
    status: "approved",
    customer: { name: "Jordan Lee", phone: "555-0102", address: "12 Maple Road" },
    tradeType: "estimate",
    summary: "Replace the faucet cartridge",
    lineItems: [
      { description: "Cartridge", quantity: 1, unitPrice: 45, total: 45 }
    ],
    smsConsent: makeApprovedSmsConsent("+15550005555", "public-signoff-note-sms-consent-hash")
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "public-signoff-note-key"
      },
      body: JSON.stringify({
        channel: "email",
        recipient: "customer@example.com",
        message: ""
      })
    });
    assert.equal(sendResponse.status, 200);
    const sendBody = await sendResponse.json();
    const token = extractCustomerSignOffToken(sendBody.job?.customerSignOff?.signOffUrl || "");

    const approvalResponse = await fetch(
      `${backend.baseUrl}/api/customer-signoffs?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          note: "Customer page note"
        })
      }
    );
    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    assert.equal(approvalBody.customerSignOff?.note, "Customer page note");
    assert.equal(approvalBody.customerSignOff?.approvalNote, "Customer page note");
  } finally {
    await backend.stop();
  }
});

test("public customer sign-off rejects expired tokens", async () => {
  const job = makeJob("job-expired-signoff", {
    status: "approved",
    customer: { name: "Taylor Chen", phone: "555-0103", address: "14 Birch Lane" },
    summary: "Replace the shower valve",
    lineItems: [{ description: "Valve", quantity: 1, unitPrice: 75, total: 75 }]
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "50"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "expired-signoff-send-key"
      },
      body: JSON.stringify({
        channel: "email",
        recipient: "customer@example.com",
        message: ""
      })
    });
    assert.equal(sendResponse.status, 200);
    const sendBody = await sendResponse.json();
    const token = extractCustomerSignOffToken(sendBody.job?.customerSignOff?.signOffUrl || "");
    assert.equal(typeof token, "string");
    assert.equal(token.length > 0, true);

    await wait(100);

    const lookupResponse = await fetch(`${backend.baseUrl}/api/public/customer-signoffs/${encodeURIComponent(token)}`);
    assert.equal(lookupResponse.status, 410);
    const lookupBody = await lookupResponse.json();
    assert.match(lookupBody.error, /expired/i);
    assert.equal(lookupBody.customerSignOff?.status, "viewed");

    const approvalResponse = await fetch(`${backend.baseUrl}/api/public/customer-signoffs/${encodeURIComponent(token)}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        approvalNote: "Too late"
      })
    });
    assert.equal(approvalResponse.status, 410);
    const approvalBody = await approvalResponse.json();
    assert.match(approvalBody.error, /expired/i);
  } finally {
    await backend.stop();
  }
});

test("backend responses expose canonical server request ids and preserve client request-id provenance", async () => {
  const backend = await startBackend();

  try {
    const providedResponse = await fetch(`${backend.baseUrl}/health`, {
      method: "GET",
      headers: {
        "x-request-id": "req-health-12345"
      }
    });

    assert.equal(providedResponse.status, 200);
    const canonicalRequestId = providedResponse.headers.get("x-tradeflow-request-id") || "";
    assert.match(canonicalRequestId, /^[a-f0-9-]{36}$/);
    assert.notEqual(canonicalRequestId, "req-health-12345");
    assert.equal(providedResponse.headers.get("x-tradeflow-client-request-id"), "req-health-12345");

    const generatedResponse = await fetch(`${backend.baseUrl}/health`);
    assert.equal(generatedResponse.status, 200);
    const generatedRequestId = generatedResponse.headers.get("x-tradeflow-request-id") || "";
    assert.match(generatedRequestId, /^[a-f0-9-]{36}$/);
    assert.equal(generatedResponse.headers.get("x-tradeflow-client-request-id"), null);
  } finally {
    await backend.stop();
  }
});

test("/metrics requires bearer auth and is not CORS-exposed", async () => {
  const backend = await startBackend();

  try {
    const unauthResponse = await fetch(`${backend.baseUrl}/metrics`);
    assert.equal(unauthResponse.status, 401);
    assert.equal(unauthResponse.headers.get("access-control-allow-origin"), null);
    const body = await unauthResponse.json();
    assert.match(body.error, /Missing bearer token/);
  } finally {
    await backend.stop();
  }
});

test("/metrics exposes aggregated http/provider/send telemetry", async () => {
  const job = makeJob("job-metrics-telemetry", { status: "approved" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const transcribeResponse = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "metrics fallback transcript" })
    });
    assert.equal(transcribeResponse.status, 200);

    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "metrics-send-key-1"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15559990001",
        message: "Metrics send call one"
      })
    });
    assert.equal(sendResponse.status, 200);

    const sendReplayResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "metrics-send-key-1"
      },
      body: JSON.stringify({
        channel: "sms",
        recipient: "+15559990001",
        message: "Replay should not add a second attempt"
      })
    });
    assert.equal(sendReplayResponse.status, 200);

    const metricsResponse = await fetch(`${backend.baseUrl}/metrics`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(metricsResponse.status, 200);
    assert.equal(metricsResponse.headers.get("access-control-allow-origin"), null);
    const metricsBody = await metricsResponse.json();

    assert.equal(metricsBody.service, "tradeflow-backend");
    assert.equal(typeof metricsBody.metrics?.startedAt, "string");
    assert.equal(typeof metricsBody.metrics?.http?.["GET /health"]?.total, "number");
    assert.equal(metricsBody.metrics?.http?.["GET /health"]?.total >= 1, true);
    assert.equal(metricsBody.metrics?.provider?.transcription?.total >= 1, true);
    assert.equal(metricsBody.metrics?.provider?.transcription?.fallback >= 1, true);
    assert.equal(metricsBody.metrics?.send?.total >= 2, true);
    assert.equal(metricsBody.metrics?.send?.replayed >= 1, true);
    assert.equal(metricsBody.metrics?.http?.["POST /api/jobs/:id/send"]?.total >= 2, true);
  } finally {
    await backend.stop();
  }
});

test("/metrics keeps unknown route cardinality bounded for random unknown paths", async () => {
  const backend = await startBackend();

  try {
    const unknownRequestCount = 48;
    for (let i = 0; i < unknownRequestCount; i += 1) {
      const randomPath = `/unknown-${i}-${Math.random().toString(16).slice(2)}/branch-${Date.now()}-${i}`;
      const response = await fetch(`${backend.baseUrl}${randomPath}`);
      assert.equal(response.status, 404);
    }

    const metricsResponse = await fetch(`${backend.baseUrl}/metrics`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(metricsResponse.status, 200);

    const metricsBody = await metricsResponse.json();
    const httpMetrics = metricsBody.metrics?.http || {};
    const unknownRouteKeys = Object.keys(httpMetrics).filter((key) => key.endsWith(" /_unknown"));

    assert.equal(unknownRouteKeys.length, 1);
    assert.equal(httpMetrics["GET /_unknown"]?.total >= unknownRequestCount, true);
    assert.equal(Object.keys(httpMetrics).some((key) => key.includes("/unknown-")), false);
  } finally {
    await backend.stop();
  }
});
test("job persistence drops device-local photo URIs and keeps backend-style URLs", async () => {
  const backend = await startBackend();
  const job = makeJob("job-photo-uri-guard", {
    photos: [
      { name: "local", url: "file:///var/mobile/Containers/Data/photo.jpg" },
      { name: "android", url: "content://media/external/images/media/99" },
      { name: "remote", url: "https://backend.test/api/media/org-demo/media-1.jpg" }
    ]
  });

  try {
    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(job)
    });

    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(Array.isArray(saveBody.job?.photos), true);
    assert.equal(saveBody.job?.photos?.length, 1);
    assert.equal(saveBody.job?.photos?.[0]?.name, "remote");
    assert.equal(saveBody.job?.photos?.[0]?.url, "https://backend.test/api/media/org-demo/media-1.jpg");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.photos?.length, 1);
    assert.equal(findBody.job?.photos?.[0]?.url, "https://backend.test/api/media/org-demo/media-1.jpg");
  } finally {
    await backend.stop();
  }
});

test("job PUT preserves customer email in response and persisted record", async () => {
  const backend = await startBackend();
  const job = makeJob("job-email-put-preserve", {
    customer: {
      name: "Email Preserve Customer",
      phone: "555-0142",
      address: "72 Cedar Ave",
      email: "qa.email@example.com"
    }
  });

  try {
    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(job)
    });

    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(saveBody.job?.customer?.email, "qa.email@example.com");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customer?.email, "qa.email@example.com");
  } finally {
    await backend.stop();
  }
});

test("/health includes provider readiness metadata", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/health`);
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(typeof body.providerReadiness?.strictMode, "boolean");
    assert.equal(typeof body.providerReadiness?.ready, "boolean");
    assert.equal(typeof body.providerReadiness?.transcription?.configured, "boolean");
    assert.equal(typeof body.providerReadiness?.extraction?.configured, "boolean");
    assert.equal(typeof body.providerReadiness?.transcription?.providers?.deepgram, "boolean");
    assert.equal(typeof body.providerReadiness?.transcription?.providers?.legacy, "boolean");
    assert.equal(typeof body.providerReadiness?.extraction?.providers?.openai, "boolean");
    assert.equal(typeof body.providerReadiness?.extraction?.providers?.legacy, "boolean");
  } finally {
    await backend.stop();
  }
});

test("/health and /health/ready redact which delivery secrets are missing from anonymous callers", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_EMAIL_RESEND_API_KEY: "",
      TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS: ""
    }
  });

  try {
    const healthResponse = await fetch(`${backend.baseUrl}/health`);
    assert.equal(healthResponse.status, 200);
    const healthBody = await healthResponse.json();

    assert.equal(healthBody.deliveryReadiness?.email?.configured, false);
    assert.equal(Object.hasOwn(healthBody.deliveryReadiness?.email || {}, "missing"), false);
    assert.equal(healthBody.deliveryReadiness?.email?.missingCount, 2);
    assert.equal(Object.hasOwn(healthBody.deliveryReadiness?.sms || {}, "missing"), false);
    assert.equal(typeof healthBody.deliveryReadiness?.sms?.missingCount, "number");

    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    const readyBody = await readyResponse.json();
    assert.equal(Object.hasOwn(readyBody.deliveryReadiness?.email || {}, "missing"), false);
    assert.equal(readyBody.deliveryReadiness?.email?.missingCount, 2);
  } finally {
    await backend.stop();
  }
});

test("provider transcription endpoint returns transcript fallback when provider is unavailable", async () => {
  const backend = await startBackend();

  try {
    const response = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "  normalized text  " })
    });

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.transcript, "normalized text");
    assert.equal(body.meta.usedFallback, true);
  } finally {
    await backend.stop();
  }
});

test("provider endpoints fail fast in strict mode when transcription provider config is missing", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "",
      TRADEFLOW_TRANSCRIPTION_PROVIDER_URL: ""
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "should not fallback in strict mode" })
    });

    assert.equal(response.status, 503);
    const body = await response.json();
    assert.match(body.error, /strict mode.*transcription provider configuration is missing/i);
  } finally {
    await backend.stop();
  }
});

test("strict provider mode reports not ready on /health/ready when provider config is missing", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "",
      TRADEFLOW_TRANSCRIPTION_PROVIDER_URL: "",
      TRADEFLOW_OPENAI_API_KEY: "",
      TRADEFLOW_EXTRACTION_PROVIDER_URL: ""
    }
  });

  try {
    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 503);

    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, false);
    assert.equal(readyBody.providerReadiness?.strictMode, true);
    assert.equal(readyBody.providerReadiness?.transcription?.configured, false);
    assert.equal(readyBody.providerReadiness?.extraction?.configured, false);
  } finally {
    await backend.stop();
  }
});

test("strict provider mode reports ready on /health/ready when provider config is present", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "test-deepgram-key",
      TRADEFLOW_OPENAI_API_KEY: "test-openai-key"
    }
  });

  try {
    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 200);

    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, true);
    assert.equal(readyBody.providerReadiness?.strictMode, true);
    assert.equal(readyBody.providerReadiness?.transcription?.configured, true);
    assert.equal(readyBody.providerReadiness?.extraction?.configured, true);
  } finally {
    await backend.stop();
  }
});

test("strict provider mode reports not ready when extraction provider config is missing", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "test-deepgram-key",
      TRADEFLOW_OPENAI_API_KEY: "",
      TRADEFLOW_EXTRACTION_PROVIDER_URL: ""
    }
  });

  try {
    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 503);

    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, false);
    assert.equal(readyBody.providerReadiness?.strictMode, true);
    assert.equal(readyBody.providerReadiness?.transcription?.configured, true);
    assert.equal(readyBody.providerReadiness?.extraction?.configured, false);
  } finally {
    await backend.stop();
  }
});

test("strict provider mode reports not ready when transcription provider config is missing", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_DEEPGRAM_API_KEY: "",
      TRADEFLOW_TRANSCRIPTION_PROVIDER_URL: "",
      TRADEFLOW_OPENAI_API_KEY: "test-openai-key"
    }
  });

  try {
    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 503);

    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, false);
    assert.equal(readyBody.providerReadiness?.strictMode, true);
    assert.equal(readyBody.providerReadiness?.transcription?.configured, false);
    assert.equal(readyBody.providerReadiness?.extraction?.configured, true);
  } finally {
    await backend.stop();
  }
});

test("provider endpoints fail fast in strict mode when extraction provider config is missing", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_STRICT_MODE: "true",
      TRADEFLOW_OPENAI_API_KEY: "",
      TRADEFLOW_EXTRACTION_PROVIDER_URL: ""
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/providers/extract`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        job: makeJob("job-strict-missing-provider"),
        transcript: "strict mode extraction should fail fast"
      })
    });

    assert.equal(response.status, 503);
    const body = await response.json();
    assert.match(body.error, /strict mode.*extraction provider configuration is missing/i);
  } finally {
    await backend.stop();
  }
});

test("provider endpoints enforce per-org request rate limits", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_RATE_LIMIT_REQUESTS: "2",
      TRADEFLOW_PROVIDER_RATE_LIMIT_WINDOW_MS: "60000"
    }
  });

  try {
    const first = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "first attempt" })
    });
    assert.equal(first.status, 200);

    const second = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "second attempt" })
    });
    assert.equal(second.status, 200);

    const third = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "third attempt" })
    });
    assert.equal(third.status, 429);
    const thirdBody = await third.json();
    assert.match(thirdBody.error, /rate limit exceeded/i);

    // A rate-limited request must still be visible in /metrics — previously the
    // 429 short-circuit skipped recordProviderCall entirely.
    const metricsResponse = await fetch(`${backend.baseUrl}/metrics`, {
      headers: authHeaders()
    });
    const metricsBody = await metricsResponse.json();
    assert.equal(metricsBody.metrics?.provider?.transcription?.total, 3);
    assert.equal(metricsBody.metrics?.provider?.transcription?.failure, 1);
  } finally {
    await backend.stop();
  }
});

test("provider rate limiting rejects before the request body is buffered", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_PROVIDER_RATE_LIMIT_REQUESTS: "1",
      TRADEFLOW_PROVIDER_RATE_LIMIT_WINDOW_MS: "60000",
      TRADEFLOW_REQUEST_BODY_LIMIT_BYTES: "100000"
    }
  });

  try {
    const first = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: "first attempt" })
    });
    assert.equal(first.status, 200);

    // This body exceeds the configured body-size limit. If the limiter check ran
    // after readJsonBody (the previous behavior), this request would fail with
    // "Request body too large" instead of the rate-limit rejection it should hit
    // first — proving the limiter now runs before the body is buffered.
    const oversizedTranscript = "x".repeat(200_000);
    const second = await fetch(`${backend.baseUrl}/api/providers/transcribe`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ transcript: oversizedTranscript })
    });

    assert.equal(second.status, 429);
    const body = await second.json();
    assert.match(body.error, /rate limit exceeded/i);
  } finally {
    await backend.stop();
  }
});

test("startup load is serialized so concurrent first requests preserve seeded and new jobs", async () => {
  const seedJob = makeJob("job-seeded");
  const backend = await startBackend({ seedJobs: [seedJob] });

  try {
    const newJob = makeJob("job-new");

    await Promise.all([
      fetch(`${backend.baseUrl}/api/jobs/job-new`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify(newJob)
      }),
      fetch(`${backend.baseUrl}/api/jobs`, {
        method: "GET",
        headers: authHeaders()
      })
    ]);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    const ids = new Set((listBody.jobs || []).map((job) => job.id));
    assert.equal(ids.has("job-seeded"), true);
    assert.equal(ids.has("job-new"), true);
  } finally {
    await backend.stop();
  }
});

test("production mode does not allow dev token fallback when auth token map is missing or invalid", async () => {
  const missingMapBackend = await startBackend({
    envOverrides: {
      NODE_ENV: "production",
      TRADEFLOW_AUTH_TOKENS: ""
    }
  });

  try {
    const response = await fetch(`${missingMapBackend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Invalid bearer token/);
  } finally {
    await missingMapBackend.stop();
  }

  const invalidMapBackend = await startBackend({
    envOverrides: {
      NODE_ENV: "production",
      TRADEFLOW_AUTH_TOKENS: "{not-json"
    }
  });

  try {
    const response = await fetch(`${invalidMapBackend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Invalid bearer token/);
  } finally {
    await invalidMapBackend.stop();
  }
});

test("non-production mode does not allow dev token fallback when auth token map is missing or invalid", async () => {
  const missingMapBackend = await startBackend({
    envOverrides: {
      TRADEFLOW_AUTH_TOKENS: ""
    }
  });

  try {
    const response = await fetch(`${missingMapBackend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Invalid bearer token/);
  } finally {
    await missingMapBackend.stop();
  }

  const invalidMapBackend = await startBackend({
    envOverrides: {
      TRADEFLOW_AUTH_TOKENS: "{not-json"
    }
  });

  try {
    const response = await fetch(`${invalidMapBackend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /Invalid bearer token/);
  } finally {
    await invalidMapBackend.stop();
  }
});

test("insecure dev token fallback is denied outside explicit local development context", async () => {
  const deniedScenarios = [
    {
      name: "missing local-context guard",
      envOverrides: {
        NODE_ENV: "development",
        TRADEFLOW_AUTH_TOKENS: "",
        TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "true",
        TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT: "false"
      }
    },
    {
      name: "missing development node env",
      envOverrides: {
        TRADEFLOW_AUTH_TOKENS: "",
        TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "true",
        TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT: "true"
      }
    },
    {
      name: "non-local staging node env",
      envOverrides: {
        NODE_ENV: "staging",
        TRADEFLOW_AUTH_TOKENS: "",
        TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "true",
        TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT: "true"
      }
    },
    {
      name: "production node env",
      envOverrides: {
        NODE_ENV: "production",
        TRADEFLOW_AUTH_TOKENS: "",
        TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "true",
        TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT: "true"
      }
    }
  ];

  for (const scenario of deniedScenarios) {
    const backend = await startBackend({
      envOverrides: scenario.envOverrides
    });

    try {
      const response = await fetch(`${backend.baseUrl}/api/jobs`, {
        method: "GET",
        headers: authHeaders()
      });

      assert.equal(response.status, 401, scenario.name);
      const body = await response.json();
      assert.match(body.error, /Invalid bearer token/, scenario.name);
    } finally {
      await backend.stop();
    }
  }
});

test("insecure dev token fallback allows explicit local development opt-in", async () => {
  const allowedScenarios = [
    {
      name: "development",
      envOverrides: {
        NODE_ENV: "development",
        TRADEFLOW_AUTH_TOKENS: "",
        TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "true",
        TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT: "true"
      }
    },
    {
      name: "test",
      envOverrides: {
        NODE_ENV: "test",
        TRADEFLOW_AUTH_TOKENS: "",
        TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "true",
        TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT: "true"
      }
    }
  ];

  for (const scenario of allowedScenarios) {
    const backend = await startBackend({
      envOverrides: scenario.envOverrides
    });

    try {
      const response = await fetch(`${backend.baseUrl}/api/jobs`, {
        method: "GET",
        headers: authHeaders()
      });

      assert.equal(response.status, 200, scenario.name);
      const body = await response.json();
      assert.ok(Array.isArray(body.jobs), scenario.name);
    } finally {
      await backend.stop();
    }
  }
});

test("production mode accepts explicitly configured auth token map", async () => {
  const backend = await startBackend({
    envOverrides: {
      NODE_ENV: "production",
      TRADEFLOW_AUTH_TOKENS: JSON.stringify({
        "prod-token": {
          orgId: "org-demo",
          userId: "user-prod"
        }
      })
    }
  });

  try {
    const response = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders({ token: "prod-token", orgId: "org-demo" })
    });

    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(Array.isArray(body.jobs));
  } finally {
    await backend.stop();
  }
});

test("journal mode preserves job CRUD endpoint compatibility", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const newJob = makeJob("job-journal-crud");

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });
    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(saveBody.job?.id, newJob.id);
    assert.equal(saveBody.persistence?.persisted, true);

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.id, newJob.id);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    const ids = new Set((listBody.jobs || []).map((job) => job.id));
    assert.equal(ids.has(newJob.id), true);
  } finally {
    await backend.stop();
  }
});

test("journal mode bootstraps from legacy snapshot without API contract changes", async () => {
  const seedJob = makeJob("job-journal-legacy-bootstrap");
  const backend = await startBackend({
    seedJobs: [seedJob],
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(seedJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.id, seedJob.id);
    assert.equal(findBody.job?.customer?.name, seedJob.customer.name);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    const ids = new Set((listBody.jobs || []).map((job) => job.id));
    assert.equal(ids.has(seedJob.id), true);
  } finally {
    await backend.stop();
  }
});

test("journal mode rewrites scrubbed transcript policy at rest on boot", async () => {
  const legacyJob = makeJob("job-journal-boot-scrubbed", {
    rawTranscript: "Legacy transcript should be scrubbed during journal startup rewrite."
  });

  const backend = await startBackend({
    seedJobs: [legacyJob],
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.rawTranscript, "");

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);
    assert.equal(stored.job.rawTranscript, "");

    const walBody = await readFile(`${backend.workspace.dataFile}.wal.jsonl`, "utf8");
    assert.equal(walBody, "");
  } finally {
    await backend.stop();
  }
});

test("journal mode rewrites key-migration records at rest on boot", async () => {
  const oldKeySecret = "integration-test-encryption-key-old";
  const primaryKeySecret = "integration-test-encryption-key-primary";
  const legacyJob = makeJob("job-journal-key-rotation-boot", {
    customer: {
      name: "Rotation Customer",
      phone: "555-0211",
      address: "211 Rotation Avenue"
    },
    rawTranscript: "Encrypted with an old key before journal boot rewrite."
  });

  const encryptedWithOldKey = {
    ...legacyJob,
    customer: {
      ...legacyJob.customer,
      phone: encryptSensitiveFieldForTest(legacyJob.customer.phone, oldKeySecret),
      address: encryptSensitiveFieldForTest(legacyJob.customer.address, oldKeySecret)
    },
    rawTranscript: encryptSensitiveFieldForTest(legacyJob.rawTranscript, oldKeySecret)
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(
      {
        version: 1,
        jobs: [
          {
            orgId: "org-demo",
            updatedAt: "2026-05-14T00:00:00.000Z",
            job: encryptedWithOldKey
          }
        ]
      },
      null,
      2
    ),
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal",
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: primaryKeySecret,
      TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING: oldKeySecret,
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customer?.phone, legacyJob.customer.phone);
    assert.equal(findBody.job?.customer?.address, legacyJob.customer.address);
    assert.equal(findBody.job?.rawTranscript, legacyJob.rawTranscript);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);
    assert.equal(stored.job.customer.phone.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.address.startsWith("enc_v1:"), true);
    assert.equal(stored.job.rawTranscript.startsWith("enc_v1:"), true);
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.phone, primaryKeySecret, {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "customer.phone" })
      }),
      legacyJob.customer.phone
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.address, primaryKeySecret, {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "customer.address" })
      }),
      legacyJob.customer.address
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.rawTranscript, primaryKeySecret, {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "rawTranscript" })
      }),
      legacyJob.rawTranscript
    );
    assert.equal(decryptSensitiveFieldForTest(stored.job.customer.phone, oldKeySecret), null);
    assert.equal(decryptSensitiveFieldForTest(stored.job.customer.address, oldKeySecret), null);
    assert.equal(decryptSensitiveFieldForTest(stored.job.rawTranscript, oldKeySecret), null);

    const walBody = await readFile(`${backend.workspace.dataFile}.wal.jsonl`, "utf8");
    assert.equal(walBody, "");
  } finally {
    await backend.stop();
  }
});

test("journal mode preserves durable writes across backend restarts", async () => {
  const firstBackend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const newJob = makeJob("job-journal-restart");
    const saveResponse = await fetch(`${firstBackend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });
    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(saveBody.job?.id, newJob.id);
    assert.equal(saveBody.persistence?.persisted, true);
  } finally {
    await firstBackend.stop({ cleanup: false });
  }

  const secondBackend = await startBackend({
    workspace: firstBackend.workspace,
    initializeDataFile: false,
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const findResponse = await fetch(`${secondBackend.baseUrl}/api/jobs/job-journal-restart`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.id, "job-journal-restart");
    assert.equal(findBody.persistence?.persisted, true);
  } finally {
    await secondBackend.stop();
  }
});

test("strict persistence mode rejects journal writes when WAL append fails", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const dataFile = join(tempDir, "jobs.json");
  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile
    },
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal",
      TRADEFLOW_BACKEND_STORAGE_LOG_FILE: tempDir,
      TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE: "true"
    }
  });

  try {
    const newJob = makeJob("job-journal-strict-write-fail");
    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 503);
    const saveBody = await saveResponse.json();
    assert.match(saveBody.error, /Durable persistence required in strict mode/i);
    assert.equal(saveBody.persistence?.persisted, false);
    assert.equal(saveBody.persistence?.reason, "file_write_failed");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 404);
  } finally {
    await backend.stop();
  }
});

test("journal mode safely recovers from WAL tail corruption and preserves valid entries", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const dataFile = join(tempDir, "jobs.json");
  const walFile = `${dataFile}.wal.jsonl`;

  const snapshotJob = makeJob("job-journal-snapshot");
  const walJob = makeJob("job-journal-wal");
  await writeFile(
    dataFile,
    JSON.stringify(
      {
        version: 1,
        jobs: [
          {
            orgId: "org-demo",
            updatedAt: "2026-05-14T00:00:00.000Z",
            job: snapshotJob
          }
        ]
      },
      null,
      2
    ),
    "utf8"
  );
  await writeFile(
    walFile,
    `${JSON.stringify(makeWalUpsertEntry(walJob))}\n{"version":1,"type":"upsert","record":`,
    "utf8"
  );

  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile
    },
    initializeDataFile: false,
    envOverrides: {
      TRADEFLOW_BACKEND_STORAGE_MODE: "journal"
    }
  });

  try {
    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    const ids = new Set((listBody.jobs || []).map((job) => job.id));
    assert.equal(ids.has(snapshotJob.id), true);
    assert.equal(ids.has(walJob.id), true);
    assert.equal(listBody.persistence?.persisted, true);
    assert.equal(listBody.persistence?.reason, "wal_tail_corrupt_recovered");

    const files = await readdir(tempDir);
    const hasWalBackup = files.some((name) => name.startsWith("jobs.json.wal.jsonl.corrupt-"));
    assert.equal(hasWalBackup, true);
  } finally {
    await backend.stop();
  }
});

test("strict persistence mode rejects writes when durable persistence fails and does not advance in-memory state", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile: tempDir
    },
    initializeDataFile: false,
    envOverrides: {
      TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE: "true"
    }
  });

  try {
    const newJob = makeJob("job-strict-persistence-reject");
    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 503);
    const saveBody = await saveResponse.json();
    assert.match(saveBody.error, /Durable persistence required in strict mode/i);
    assert.equal(saveBody.persistence?.persisted, false);
    assert.equal(saveBody.persistence?.reason, "file_write_failed");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 404);

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    assert.deepEqual(listBody.jobs, []);
  } finally {
    await backend.stop();
  }
});

test("strict persistence mode reports not ready on /health/ready when persistence is degraded", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile: tempDir
    },
    initializeDataFile: false,
    envOverrides: {
      TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE: "true"
    }
  });

  try {
    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/job-readiness-degraded`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(makeJob("job-readiness-degraded"))
    });
    assert.equal(saveResponse.status, 503);

    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 503);
    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, false);
    assert.equal(readyBody.persistenceStrictMode, true);
    assert.equal(readyBody.persistence?.persisted, false);
    assert.equal(readyBody.persistence?.reason, "file_write_failed");

    const healthResponse = await fetch(`${backend.baseUrl}/health`);
    assert.equal(healthResponse.status, 200);
    const healthBody = await healthResponse.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.persistenceStrictMode, true);
  } finally {
    await backend.stop();
  }
});

test("strict persistence readiness reports snapshot read diagnostics", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile: tempDir
    },
    initializeDataFile: false,
    envOverrides: {
      TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE: "true"
    }
  });

  try {
    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 503);
    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, false);
    assert.equal(readyBody.persistence?.persisted, false);
    assert.equal(readyBody.persistence?.reason, "snapshot_file_read_failed");
    assert.equal(typeof readyBody.persistence?.detail, "string");
    assert.equal(readyBody.persistence.detail.length > 0, true);
  } finally {
    await backend.stop();
  }
});

test("non-strict mode keeps backward-compatible write behavior when durable persistence fails", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const backend = await startBackend({
    workspace: {
      tempDir,
      dataFile: tempDir
    },
    initializeDataFile: false
  });

  try {
    const newJob = makeJob("job-nonstrict-persistence-failure");
    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(saveBody.job?.id, newJob.id);
    assert.equal(saveBody.persistence?.persisted, false);
    assert.equal(saveBody.persistence?.reason, "file_write_failed");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.id, newJob.id);

    const readyResponse = await fetch(`${backend.baseUrl}/health/ready`);
    assert.equal(readyResponse.status, 200);
    const readyBody = await readyResponse.json();
    assert.equal(readyBody.ready, true);
    assert.equal(readyBody.persistenceStrictMode, false);
  } finally {
    await backend.stop();
  }
});

test("backend scrubs transcripts from persisted jobs by default policy", async () => {
  const backend = await startBackend();

  try {
    const newJob = makeJob("job-privacy-default", {
      rawTranscript: "Sensitive customer transcript should not persist."
    });

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(saveBody.job?.rawTranscript, "");

    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.rawTranscript, "");

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === newJob.id);
    assert.ok(stored);
    assert.equal(stored.job.rawTranscript, "");
  } finally {
    await backend.stop();
  }
});

test("backend allows transcript persistence when policy is explicitly set to store", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const newJob = makeJob("job-privacy-store", {
      rawTranscript: "Keep transcript for explicit debugging mode."
    });

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 200);
    const saveBody = await saveResponse.json();
    assert.equal(saveBody.job?.rawTranscript, "Keep transcript for explicit debugging mode.");

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === newJob.id);
    assert.ok(stored);
    assert.equal(stored.job.rawTranscript, "Keep transcript for explicit debugging mode.");
  } finally {
    await backend.stop();
  }
});

test("backend persists sensitive fields encrypted at rest when encryption key is configured", async () => {
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key",
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const newJob = makeJob("job-encrypted-at-rest", {
      customer: {
        name: "Encrypted Customer",
        phone: "555-0177",
        address: "900 Hidden Lane",
        email: "encrypted@example.com"
      },
      rawTranscript: "Store this transcript encrypted at rest."
    });

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === newJob.id);
    assert.ok(stored);
    assert.equal(stored.job.customer.phone === newJob.customer.phone, false);
    assert.equal(stored.job.customer.address === newJob.customer.address, false);
    assert.equal(stored.job.customer.email === newJob.customer.email, false);
    assert.equal(stored.job.rawTranscript === newJob.rawTranscript, false);
    assert.equal(stored.job.customer.phone.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.address.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.email.startsWith("enc_v1:"), true);
    assert.equal(stored.job.rawTranscript.startsWith("enc_v1:"), true);
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.phone, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: newJob.id, fieldPath: "customer.phone" })
      }),
      newJob.customer.phone
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.address, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: newJob.id, fieldPath: "customer.address" })
      }),
      newJob.customer.address
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.email, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: newJob.id, fieldPath: "customer.email" })
      }),
      newJob.customer.email
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.rawTranscript, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: newJob.id, fieldPath: "rawTranscript" })
      }),
      newJob.rawTranscript
    );
  } finally {
    await backend.stop();
  }
});

test("backend loads legacy plaintext records with encryption enabled and rewrites them encrypted at rest", async () => {
  const legacyJob = makeJob("job-legacy-plaintext", {
    customer: {
      name: "Legacy Customer",
      phone: "555-0188",
      address: "17 Legacy Way"
    },
    rawTranscript: "Legacy transcript persisted before encryption rollout."
  });

  const backend = await startBackend({
    seedJobs: [legacyJob],
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key",
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customer?.phone, legacyJob.customer.phone);
    assert.equal(findBody.job?.customer?.address, legacyJob.customer.address);
    assert.equal(findBody.job?.rawTranscript, legacyJob.rawTranscript);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);
    assert.equal(stored.job.customer.phone.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.address.startsWith("enc_v1:"), true);
    assert.equal(stored.job.rawTranscript.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.phone === legacyJob.customer.phone, false);
    assert.equal(stored.job.customer.address === legacyJob.customer.address, false);
    assert.equal(stored.job.rawTranscript === legacyJob.rawTranscript, false);
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.phone, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "customer.phone" })
      }),
      legacyJob.customer.phone
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.address, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "customer.address" })
      }),
      legacyJob.customer.address
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.rawTranscript, "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "rawTranscript" })
      }),
      legacyJob.rawTranscript
    );
  } finally {
    await backend.stop();
  }
});

test("backend reads old-key encrypted records via key ring and rewrites them with primary key on durable write", async () => {
  const oldKeySecret = "integration-test-encryption-key-old";
  const primaryKeySecret = "integration-test-encryption-key-primary";
  const legacyJob = makeJob("job-key-rotation", {
    customer: {
      name: "Rotation Customer",
      phone: "555-0199",
      address: "91 Rotation Road"
    },
    rawTranscript: "Encrypted with an old key before key rotation."
  });

  const encryptedWithOldKey = {
    ...legacyJob,
    customer: {
      ...legacyJob.customer,
      phone: encryptSensitiveFieldForTest(legacyJob.customer.phone, oldKeySecret),
      address: encryptSensitiveFieldForTest(legacyJob.customer.address, oldKeySecret)
    },
    rawTranscript: encryptSensitiveFieldForTest(legacyJob.rawTranscript, oldKeySecret)
  };

  assert.equal(
    decryptSensitiveFieldForTest(encryptedWithOldKey.customer.phone, oldKeySecret),
    legacyJob.customer.phone
  );

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(
      {
        version: 1,
        jobs: [
          {
            orgId: "org-demo",
            updatedAt: "2026-05-14T00:00:00.000Z",
            job: encryptedWithOldKey
          }
        ]
      },
      null,
      2
    ),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: primaryKeySecret,
      TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING: oldKeySecret,
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customer?.phone, legacyJob.customer.phone);
    assert.equal(findBody.job?.customer?.address, legacyJob.customer.address);
    assert.equal(findBody.job?.rawTranscript, legacyJob.rawTranscript);

    const upsertResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(findBody.job)
    });
    assert.equal(upsertResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);
    assert.equal(stored.job.customer.phone.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.address.startsWith("enc_v1:"), true);
    assert.equal(stored.job.rawTranscript.startsWith("enc_v1:"), true);
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.phone, primaryKeySecret, {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "customer.phone" })
      }),
      legacyJob.customer.phone
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customer.address, primaryKeySecret, {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "customer.address" })
      }),
      legacyJob.customer.address
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.rawTranscript, primaryKeySecret, {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: legacyJob.id, fieldPath: "rawTranscript" })
      }),
      legacyJob.rawTranscript
    );
    assert.equal(decryptSensitiveFieldForTest(stored.job.customer.phone, oldKeySecret), null);
    assert.equal(decryptSensitiveFieldForTest(stored.job.customer.address, oldKeySecret), null);
    assert.equal(decryptSensitiveFieldForTest(stored.job.rawTranscript, oldKeySecret), null);
  } finally {
    await backend.stop();
  }
});

test("backend does not decrypt encrypted records when only key ring is configured", async () => {
  const oldKeySecret = "integration-test-encryption-key-old";
  const legacyJob = makeJob("job-key-ring-only", {
    customer: {
      name: "Ring Only Customer",
      phone: "555-0188",
      address: "22 Cipher Lane"
    },
    rawTranscript: "Should remain encrypted without a primary key."
  });

  const encryptedWithOldKey = {
    ...legacyJob,
    customer: {
      ...legacyJob.customer,
      phone: encryptSensitiveFieldForTest(legacyJob.customer.phone, oldKeySecret),
      address: encryptSensitiveFieldForTest(legacyJob.customer.address, oldKeySecret)
    },
    rawTranscript: encryptSensitiveFieldForTest(legacyJob.rawTranscript, oldKeySecret)
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(
      {
        version: 1,
        jobs: [
          {
            orgId: "org-demo",
            updatedAt: "2026-05-14T00:00:00.000Z",
            job: encryptedWithOldKey
          }
        ]
      },
      null,
      2
    ),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING: oldKeySecret,
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customer?.phone, "");
    assert.equal(findBody.job?.customer?.address, "");
    assert.equal(findBody.job?.rawTranscript, "");

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/job-ring-only-trigger`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(makeJob("job-ring-only-trigger"))
    });
    assert.equal(saveResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);
    assert.equal(stored.job.customer.phone, encryptedWithOldKey.customer.phone);
    assert.equal(stored.job.customer.address, encryptedWithOldKey.customer.address);
    assert.equal(stored.job.rawTranscript, encryptedWithOldKey.rawTranscript);
  } finally {
    await backend.stop();
  }
});

test("backend persists sms consent PII encrypted at rest on the job record when encryption key is configured", async () => {
  // Sister surface to the SENSITIVE_JOB_FIELDS coverage above and to the
  // SMS-consent registry's own field-level encryption (see
  // tests/backend-sms-consent-registry.test.js): job.smsConsent carries the
  // same category of PII (phone number, approver name, notes) but lives on
  // the job record itself, not the registry file.
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key"
    }
  });

  try {
    const newJob = makeJob("job-sms-consent-encrypted-at-rest", {
      smsConsent: {
        tokenHash: "sms-consent-token-hash",
        issuedAt: "2026-05-14T00:00:00.000Z",
        expiresAt: "2026-05-21T00:00:00.000Z",
        status: "approved",
        requestedAt: "2026-05-14T00:00:00.000Z",
        approvedAt: "2026-05-14T00:05:00.000Z",
        approvedByName: "Alex Rivera",
        approvalNote: "Approved via SMS",
        note: "Approved via SMS",
        updatedAt: "2026-05-14T00:05:00.000Z",
        deliveryChannel: "sms",
        requestedPhone: "+15550006666"
      }
    });

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });
    assert.equal(saveResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === newJob.id);
    assert.ok(stored);

    // tokenHash/status/timestamps stay plaintext -- they're needed for
    // findBySmsConsentTokenHash's index scan and expiry checks.
    assert.equal(stored.job.smsConsent.tokenHash, "sms-consent-token-hash");
    assert.equal(stored.job.smsConsent.status, "approved");

    for (const fieldPath of ["requestedPhone", "approvedByName", "approvalNote", "note"]) {
      const persisted = stored.job.smsConsent[fieldPath];
      assert.equal(persisted.startsWith("enc_v1:"), true, `smsConsent.${fieldPath} should be encrypted`);
      assert.notEqual(persisted, newJob.smsConsent[fieldPath]);
    }

    const decryptField = (fieldPath) =>
      decryptSensitiveFieldForTest(stored.job.smsConsent[fieldPath], "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId: newJob.id, fieldPath: `smsConsent.${fieldPath}` })
      });
    assert.equal(decryptField("requestedPhone"), "+15550006666");
    assert.equal(decryptField("approvedByName"), "Alex Rivera");
    assert.equal(decryptField("approvalNote"), "Approved via SMS");
    assert.equal(decryptField("note"), "Approved via SMS");

    // Decrypt is transparent to API callers.
    const getResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(getResponse.status, 200);
    const getBody = await getResponse.json();
    assert.equal(getBody.job?.smsConsent?.requestedPhone, "+15550006666");
    assert.equal(getBody.job?.smsConsent?.approvedByName, "Alex Rivera");
    assert.equal(getBody.job?.smsConsent?.approvalNote, "Approved via SMS");
    assert.equal(getBody.job?.smsConsent?.note, "Approved via SMS");
  } finally {
    await backend.stop();
  }
});

test("backend loads legacy plaintext sms consent PII and rewrites it encrypted at rest", async () => {
  const legacyJob = makeJob("job-sms-consent-legacy-plaintext", {
    smsConsent: {
      tokenHash: "legacy-sms-consent-token-hash",
      issuedAt: "2026-05-01T00:00:00.000Z",
      expiresAt: "2026-05-08T00:00:00.000Z",
      status: "approved",
      requestedAt: "2026-05-01T00:00:00.000Z",
      approvedAt: "2026-05-01T00:05:00.000Z",
      approvedByName: "Legacy Approver",
      approvalNote: "Legacy approval note",
      note: "Legacy approval note",
      updatedAt: "2026-05-01T00:05:00.000Z",
      deliveryChannel: "sms",
      requestedPhone: "5551234567"
    }
  });

  const backend = await startBackend({
    seedJobs: [legacyJob],
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.smsConsent?.requestedPhone, "5551234567");
    assert.equal(findBody.job?.smsConsent?.approvedByName, "Legacy Approver");
    assert.equal(findBody.job?.smsConsent?.approvalNote, "Legacy approval note");

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);

    for (const fieldPath of ["requestedPhone", "approvedByName", "approvalNote", "note"]) {
      assert.equal(
        stored.job.smsConsent[fieldPath].startsWith("enc_v1:"),
        true,
        `smsConsent.${fieldPath} should be rewritten encrypted`
      );
      assert.notEqual(stored.job.smsConsent[fieldPath], legacyJob.smsConsent[fieldPath]);
    }

    const decryptField = (fieldPath) =>
      decryptSensitiveFieldForTest(stored.job.smsConsent[fieldPath], "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({
          orgId: "org-demo",
          jobId: legacyJob.id,
          fieldPath: `smsConsent.${fieldPath}`
        })
      });
    assert.equal(decryptField("requestedPhone"), "5551234567");
    assert.equal(decryptField("approvedByName"), "Legacy Approver");
  } finally {
    await backend.stop();
  }
});

test("backend reads old-key encrypted sms consent PII via key ring and rewrites it with the primary key", async () => {
  const oldKeySecret = "integration-test-encryption-key-old";
  const primaryKeySecret = "integration-test-encryption-key-primary";
  const jobId = "job-sms-consent-key-rotation";
  const fieldAad = (fieldPath) =>
    buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId, fieldPath: `smsConsent.${fieldPath}` });

  const legacyJob = makeJob(jobId, {
    smsConsent: {
      tokenHash: "rotation-sms-consent-token-hash",
      issuedAt: "2026-05-01T00:00:00.000Z",
      expiresAt: "2026-05-08T00:00:00.000Z",
      status: "approved",
      requestedAt: "2026-05-01T00:00:00.000Z",
      approvedAt: "2026-05-01T00:05:00.000Z",
      approvedByName: "Rotation Approver",
      approvalNote: "Rotation note",
      note: "Rotation note",
      updatedAt: "2026-05-01T00:05:00.000Z",
      deliveryChannel: "sms",
      requestedPhone: "5559876543"
    }
  });

  const encryptedWithOldKey = {
    ...legacyJob,
    smsConsent: {
      ...legacyJob.smsConsent,
      requestedPhone: encryptSensitiveFieldForTest(legacyJob.smsConsent.requestedPhone, oldKeySecret, {
        aad: fieldAad("requestedPhone")
      }),
      approvedByName: encryptSensitiveFieldForTest(legacyJob.smsConsent.approvedByName, oldKeySecret, {
        aad: fieldAad("approvedByName")
      }),
      approvalNote: encryptSensitiveFieldForTest(legacyJob.smsConsent.approvalNote, oldKeySecret, {
        aad: fieldAad("approvalNote")
      }),
      note: encryptSensitiveFieldForTest(legacyJob.smsConsent.note, oldKeySecret, {
        aad: fieldAad("note")
      })
    }
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(
      {
        version: 1,
        jobs: [
          {
            orgId: "org-demo",
            updatedAt: "2026-05-14T00:00:00.000Z",
            job: encryptedWithOldKey
          }
        ]
      },
      null,
      2
    ),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: primaryKeySecret,
      TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING: oldKeySecret
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.smsConsent?.requestedPhone, legacyJob.smsConsent.requestedPhone);
    assert.equal(findBody.job?.smsConsent?.approvedByName, legacyJob.smsConsent.approvedByName);

    const upsertResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(findBody.job)
    });
    assert.equal(upsertResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === jobId);
    assert.ok(stored);
    assert.equal(stored.job.smsConsent.requestedPhone.startsWith("enc_v1:"), true);

    assert.equal(
      decryptSensitiveFieldForTest(stored.job.smsConsent.requestedPhone, primaryKeySecret, {
        aad: fieldAad("requestedPhone")
      }),
      legacyJob.smsConsent.requestedPhone
    );
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.smsConsent.approvedByName, primaryKeySecret, {
        aad: fieldAad("approvedByName")
      }),
      legacyJob.smsConsent.approvedByName
    );
    // No longer decryptable under the retired key -- confirms the rewrite
    // actually re-encrypted with the primary key rather than leaving the
    // old ciphertext in place.
    assert.equal(decryptSensitiveFieldForTest(stored.job.smsConsent.requestedPhone, oldKeySecret), null);
  } finally {
    await backend.stop();
  }
});

test("backend safely redacts undecryptable sms consent PII on the job record while keeping the record and APIs operational", async () => {
  const jobId = "job-sms-consent-undecryptable";
  const undecryptableRecord = {
    version: 1,
    jobs: [
      {
        orgId: "org-demo",
        updatedAt: "2026-05-14T00:00:00.000Z",
        job: {
          ...makeJob(jobId),
          smsConsent: {
            tokenHash: "undecryptable-sms-consent-token-hash",
            issuedAt: "2026-05-01T00:00:00.000Z",
            expiresAt: "2026-05-08T00:00:00.000Z",
            status: "approved",
            requestedAt: "2026-05-01T00:00:00.000Z",
            approvedAt: "2026-05-01T00:05:00.000Z",
            approvedByName: "enc_v1:not-valid-base64",
            approvalNote: "enc_v1:short",
            note: "",
            updatedAt: "2026-05-01T00:05:00.000Z",
            deliveryChannel: "sms",
            requestedPhone: "enc_v1:also-not-valid-base64"
          }
        }
      }
    ]
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(undecryptableRecord, null, 2),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    // Undecryptable fields redact to empty rather than crashing the record,
    // and (critically) do not fall back to a "Customer"-style placeholder
    // that would mask the decrypt failure and get re-encrypted over the
    // real ciphertext on the next write.
    assert.equal(findBody.job?.smsConsent?.requestedPhone, "");
    assert.equal(findBody.job?.smsConsent?.approvedByName, "");
    assert.equal(findBody.job?.smsConsent?.approvalNote, "");
    // The record itself, and its non-sensitive fields, survive.
    assert.equal(findBody.job?.smsConsent?.status, "approved");
    assert.equal(findBody.job?.smsConsent?.tokenHash, "undecryptable-sms-consent-token-hash");

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
  } finally {
    await backend.stop();
  }
});

test("backend persists customer sign-off PII encrypted at rest on the job record when encryption key is configured", async () => {
  // Sister surface to job.smsConsent above: job.customerSignOff (the
  // customer e-signature/estimate-approval flow) carries the same shape of
  // PII (approver name, free-text notes) but is a distinct consent object
  // with no phone/email field of its own.
  const backend = await startBackend({
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key"
    }
  });

  try {
    const newJob = makeJob("job-customer-signoff-encrypted-at-rest", {
      customerSignOff: {
        tokenHash: "customer-signoff-token-hash",
        issuedAt: "2026-05-14T00:00:00.000Z",
        expiresAt: "2026-05-21T00:00:00.000Z",
        status: "approved",
        viewedAt: "2026-05-14T00:01:00.000Z",
        signedOffAt: "2026-05-14T00:05:00.000Z",
        approvedAt: "2026-05-14T00:05:00.000Z",
        approvedByName: "Jordan Lee",
        approvalNote: "Looks good to me",
        note: "Looks good to me",
        updatedAt: "2026-05-14T00:05:00.000Z",
        deliveryChannel: "email"
      }
    });

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });
    assert.equal(saveResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === newJob.id);
    assert.ok(stored);

    // tokenHash/status/timestamps stay plaintext -- needed for
    // findByCustomerSignOffTokenHash's index scan and expiry checks.
    assert.equal(stored.job.customerSignOff.tokenHash, "customer-signoff-token-hash");
    assert.equal(stored.job.customerSignOff.status, "approved");

    for (const fieldPath of ["approvedByName", "approvalNote", "note"]) {
      const persisted = stored.job.customerSignOff[fieldPath];
      assert.equal(persisted.startsWith("enc_v1:"), true, `customerSignOff.${fieldPath} should be encrypted`);
      assert.notEqual(persisted, newJob.customerSignOff[fieldPath]);
    }

    const decryptField = (fieldPath) =>
      decryptSensitiveFieldForTest(stored.job.customerSignOff[fieldPath], "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({
          orgId: "org-demo",
          jobId: newJob.id,
          fieldPath: `customerSignOff.${fieldPath}`
        })
      });
    assert.equal(decryptField("approvedByName"), "Jordan Lee");
    assert.equal(decryptField("approvalNote"), "Looks good to me");
    assert.equal(decryptField("note"), "Looks good to me");

    // Decrypt is transparent to API callers.
    const getResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(getResponse.status, 200);
    const getBody = await getResponse.json();
    assert.equal(getBody.job?.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(getBody.job?.customerSignOff?.approvalNote, "Looks good to me");
    assert.equal(getBody.job?.customerSignOff?.note, "Looks good to me");
  } finally {
    await backend.stop();
  }
});

test("backend loads legacy plaintext customer sign-off PII and rewrites it encrypted at rest", async () => {
  const legacyJob = makeJob("job-customer-signoff-legacy-plaintext", {
    customerSignOff: {
      tokenHash: "legacy-customer-signoff-token-hash",
      issuedAt: "2026-05-01T00:00:00.000Z",
      expiresAt: "2026-05-08T00:00:00.000Z",
      status: "approved",
      viewedAt: "2026-05-01T00:01:00.000Z",
      signedOffAt: "2026-05-01T00:05:00.000Z",
      approvedAt: "2026-05-01T00:05:00.000Z",
      approvedByName: "Legacy Approver",
      approvalNote: "Legacy approval note",
      note: "Legacy approval note",
      updatedAt: "2026-05-01T00:05:00.000Z",
      deliveryChannel: "email"
    }
  });

  const backend = await startBackend({
    seedJobs: [legacyJob],
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(legacyJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customerSignOff?.approvedByName, "Legacy Approver");
    assert.equal(findBody.job?.customerSignOff?.approvalNote, "Legacy approval note");

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === legacyJob.id);
    assert.ok(stored);

    for (const fieldPath of ["approvedByName", "approvalNote", "note"]) {
      assert.equal(
        stored.job.customerSignOff[fieldPath].startsWith("enc_v1:"),
        true,
        `customerSignOff.${fieldPath} should be rewritten encrypted`
      );
      assert.notEqual(stored.job.customerSignOff[fieldPath], legacyJob.customerSignOff[fieldPath]);
    }

    const decryptField = (fieldPath) =>
      decryptSensitiveFieldForTest(stored.job.customerSignOff[fieldPath], "integration-test-encryption-key", {
        aad: buildSensitiveFieldAadForTest({
          orgId: "org-demo",
          jobId: legacyJob.id,
          fieldPath: `customerSignOff.${fieldPath}`
        })
      });
    assert.equal(decryptField("approvedByName"), "Legacy Approver");
    assert.equal(decryptField("approvalNote"), "Legacy approval note");
  } finally {
    await backend.stop();
  }
});

test("backend reads old-key encrypted customer sign-off PII via key ring and rewrites it with the primary key", async () => {
  const oldKeySecret = "integration-test-encryption-key-old";
  const primaryKeySecret = "integration-test-encryption-key-primary";
  const jobId = "job-customer-signoff-key-rotation";
  const fieldAad = (fieldPath) =>
    buildSensitiveFieldAadForTest({ orgId: "org-demo", jobId, fieldPath: `customerSignOff.${fieldPath}` });

  const legacyJob = makeJob(jobId, {
    customerSignOff: {
      tokenHash: "rotation-customer-signoff-token-hash",
      issuedAt: "2026-05-01T00:00:00.000Z",
      expiresAt: "2026-05-08T00:00:00.000Z",
      status: "approved",
      viewedAt: "2026-05-01T00:01:00.000Z",
      signedOffAt: "2026-05-01T00:05:00.000Z",
      approvedAt: "2026-05-01T00:05:00.000Z",
      approvedByName: "Rotation Approver",
      approvalNote: "Rotation note",
      note: "Rotation note",
      updatedAt: "2026-05-01T00:05:00.000Z",
      deliveryChannel: "email"
    }
  });

  const encryptedWithOldKey = {
    ...legacyJob,
    customerSignOff: {
      ...legacyJob.customerSignOff,
      approvedByName: encryptSensitiveFieldForTest(legacyJob.customerSignOff.approvedByName, oldKeySecret, {
        aad: fieldAad("approvedByName")
      }),
      approvalNote: encryptSensitiveFieldForTest(legacyJob.customerSignOff.approvalNote, oldKeySecret, {
        aad: fieldAad("approvalNote")
      }),
      note: encryptSensitiveFieldForTest(legacyJob.customerSignOff.note, oldKeySecret, {
        aad: fieldAad("note")
      })
    }
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(
      {
        version: 1,
        jobs: [
          {
            orgId: "org-demo",
            updatedAt: "2026-05-14T00:00:00.000Z",
            job: encryptedWithOldKey
          }
        ]
      },
      null,
      2
    ),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: primaryKeySecret,
      TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING: oldKeySecret
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customerSignOff?.approvedByName, legacyJob.customerSignOff.approvedByName);

    const upsertResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(findBody.job)
    });
    assert.equal(upsertResponse.status, 200);

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === jobId);
    assert.ok(stored);
    assert.equal(stored.job.customerSignOff.approvedByName.startsWith("enc_v1:"), true);

    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customerSignOff.approvedByName, primaryKeySecret, {
        aad: fieldAad("approvedByName")
      }),
      legacyJob.customerSignOff.approvedByName
    );
    // No longer decryptable under the retired key -- confirms the rewrite
    // actually re-encrypted with the primary key rather than leaving the
    // old ciphertext in place.
    assert.equal(decryptSensitiveFieldForTest(stored.job.customerSignOff.approvedByName, oldKeySecret), null);
  } finally {
    await backend.stop();
  }
});

test("backend safely redacts undecryptable customer sign-off PII on the job record while keeping the record and APIs operational", async () => {
  const jobId = "job-customer-signoff-undecryptable";
  const undecryptableRecord = {
    version: 1,
    jobs: [
      {
        orgId: "org-demo",
        updatedAt: "2026-05-14T00:00:00.000Z",
        job: {
          ...makeJob(jobId),
          customerSignOff: {
            tokenHash: "undecryptable-customer-signoff-token-hash",
            issuedAt: "2026-05-01T00:00:00.000Z",
            expiresAt: "2026-05-08T00:00:00.000Z",
            status: "approved",
            viewedAt: "2026-05-01T00:01:00.000Z",
            signedOffAt: "2026-05-01T00:05:00.000Z",
            approvedAt: "2026-05-01T00:05:00.000Z",
            approvedByName: "enc_v1:not-valid-base64",
            approvalNote: "enc_v1:short",
            note: "",
            updatedAt: "2026-05-01T00:05:00.000Z",
            deliveryChannel: "email"
          }
        }
      }
    ]
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(undecryptableRecord, null, 2),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    // Undecryptable fields redact to empty rather than crashing the record,
    // and (critically) do not fall back to a "Customer"-style placeholder
    // that would mask the decrypt failure and get re-encrypted over the
    // real ciphertext on the next write.
    assert.equal(findBody.job?.customerSignOff?.approvedByName, "");
    assert.equal(findBody.job?.customerSignOff?.approvalNote, "");
    // The record itself, and its non-sensitive fields, survive.
    assert.equal(findBody.job?.customerSignOff?.status, "approved");
    assert.equal(findBody.job?.customerSignOff?.tokenHash, "undecryptable-customer-signoff-token-hash");

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);
  } finally {
    await backend.stop();
  }
});

test("public customer sign-off approval encrypts approver name and note at rest, alongside the already-encrypted sms consent", async () => {
  // End-to-end companion to "public customer sign-off lookup and approval
  // persist approval metadata" above: same real HTTP flow, with an
  // encryption key configured, confirming customerSignOff PII is encrypted
  // at rest on write, decrypted transparently on read, and coexists
  // correctly with the job's already-encrypted smsConsent fields.
  const job = makeJob("job-public-signoff-encrypted", {
    customer: { name: "Jordan Lee", phone: "+15550005555", address: "500 Market St", email: "jordan@example.com" },
    tradeType: "estimate",
    status: "approved",
    summary: "Public sign-off encrypted at rest",
    lineItems: [{ description: "Labor", quantity: 1, unitPrice: 155, total: 155 }],
    smsConsent: makeApprovedSmsConsent("+15550005555", "public-signoff-encrypted-sms-consent-hash")
  });
  const backend = await startBackend({
    seedJobs: [job],
    envOverrides: {
      TRADEFLOW_CUSTOMER_SIGNOFF_PAGE_BASE_URL: "https://customer.tradeflow.test/signoff",
      TRADEFLOW_CUSTOMER_SIGNOFF_TOKEN_TTL_MS: "60000",
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-signoff-encryption-key"
    }
  });

  try {
    const sendResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(job.id)}/send`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Idempotency-Key": "public-signoff-encrypted-send-key"
      },
      body: JSON.stringify({
        channel: "email",
        recipient: "customer@example.com",
        message: ""
      })
    });
    assert.equal(sendResponse.status, 200);
    const sendBody = await sendResponse.json();
    const token = extractCustomerSignOffToken(sendBody.job?.customerSignOff?.signOffUrl || "");
    assert.equal(typeof token, "string");
    assert.equal(token.length > 0, true);

    const approvalResponse = await fetch(
      `${backend.baseUrl}/api/public/customer-signoffs/${encodeURIComponent(token)}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalNote: "Looks good to me" })
      }
    );
    assert.equal(approvalResponse.status, 200);
    const approvalBody = await approvalResponse.json();
    // API surface stays plaintext regardless of encryption-at-rest.
    assert.equal(approvalBody.customerSignOff?.status, "approved");
    assert.equal(approvalBody.customerSignOff?.approvedByName, "Jordan Lee");
    assert.equal(approvalBody.customerSignOff?.approvalNote, "Looks good to me");

    const store = JSON.parse(await readFile(backend.workspace.dataFile, "utf8"));
    const stored = (store.jobs || []).find((entry) => entry?.job?.id === job.id);
    assert.ok(stored);

    for (const fieldPath of ["approvedByName", "approvalNote", "note"]) {
      assert.equal(
        stored.job.customerSignOff[fieldPath].startsWith("enc_v1:"),
        true,
        `customerSignOff.${fieldPath} should be encrypted`
      );
    }
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.customerSignOff.approvedByName, "integration-test-signoff-encryption-key", {
        aad: buildSensitiveFieldAadForTest({
          orgId: "org-demo",
          jobId: job.id,
          fieldPath: "customerSignOff.approvedByName"
        })
      }),
      "Jordan Lee"
    );

    // The pre-seeded smsConsent PII on the same job record is also
    // encrypted, independently -- confirms the two consent surfaces on one
    // job coexist correctly.
    for (const fieldPath of ["requestedPhone", "approvedByName", "approvalNote", "note"]) {
      assert.equal(
        stored.job.smsConsent[fieldPath].startsWith("enc_v1:"),
        true,
        `smsConsent.${fieldPath} should be encrypted`
      );
    }
    assert.equal(
      decryptSensitiveFieldForTest(stored.job.smsConsent.requestedPhone, "integration-test-signoff-encryption-key", {
        aad: buildSensitiveFieldAadForTest({
          orgId: "org-demo",
          jobId: job.id,
          fieldPath: "smsConsent.requestedPhone"
        })
      }),
      "+15550005555"
    );
  } finally {
    await backend.stop();
  }
});

test("backend preserves schedule fields through job read/write roundtrip", async () => {
  const scheduledJob = makeJob("job-schedule-roundtrip", {
    scheduledFor: "2026-06-24",
    assignedTo: "Dana"
  });

  const backend = await startBackend({
    seedJobs: [scheduledJob]
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(scheduledJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.scheduledFor, scheduledJob.scheduledFor);
    assert.equal(findBody.job?.assignedTo, scheduledJob.assignedTo);

    const upsertResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(scheduledJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(findBody.job)
    });
    assert.equal(upsertResponse.status, 200);

    const upsertBody = await upsertResponse.json();
    assert.equal(upsertBody.job?.scheduledFor, scheduledJob.scheduledFor);
    assert.equal(upsertBody.job?.assignedTo, scheduledJob.assignedTo);
  } finally {
    await backend.stop();
  }
});

test("backend tolerates null scheduledFor values during job read/write roundtrip", async () => {
  const nullScheduledJob = makeJob("job-schedule-null", {
    scheduledFor: null,
    assignedTo: "Dana"
  });

  const backend = await startBackend({
    seedJobs: [nullScheduledJob]
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(nullScheduledJob.id)}`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.scheduledFor, "");
    assert.equal(findBody.job?.assignedTo, nullScheduledJob.assignedTo);

    const upsertResponse = await fetch(`${backend.baseUrl}/api/jobs/${encodeURIComponent(nullScheduledJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(findBody.job)
    });
    assert.equal(upsertResponse.status, 200);

    const upsertBody = await upsertResponse.json();
    assert.equal(upsertBody.job?.scheduledFor, "");
    assert.equal(upsertBody.job?.assignedTo, nullScheduledJob.assignedTo);
  } finally {
    await backend.stop();
  }
});

test("backend safely redacts undecryptable encrypted payloads while keeping APIs operational", async () => {
  const undecryptableRecord = {
    version: 1,
    jobs: [
      {
        orgId: "org-demo",
        updatedAt: "2026-05-14T00:00:00.000Z",
        job: {
          ...makeJob("job-undecryptable"),
          customer: {
            name: "Corrupt Ciphertext Customer",
            phone: "enc_v1:not-valid-base64",
            address: "enc_v1:short"
          },
          rawTranscript: "enc_v1:also-not-valid-base64"
        }
      }
    ]
  };

  const backend = await startBackend({
    rawDataFileText: JSON.stringify(undecryptableRecord, null, 2),
    envOverrides: {
      TRADEFLOW_BACKEND_ENCRYPTION_KEY: "integration-test-encryption-key",
      TRADEFLOW_BACKEND_TRANSCRIPT_POLICY: "store"
    }
  });

  try {
    const findResponse = await fetch(`${backend.baseUrl}/api/jobs/job-undecryptable`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const findBody = await findResponse.json();
    assert.equal(findBody.job?.customer?.phone, "");
    assert.equal(findBody.job?.customer?.address, "");
    assert.equal(findBody.job?.rawTranscript, "");

    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });
    assert.equal(listResponse.status, 200);

    const saveResponse = await fetch(`${backend.baseUrl}/api/jobs/job-undecryptable-new`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(makeJob("job-undecryptable-new"))
    });
    assert.equal(saveResponse.status, 200);
  } finally {
    await backend.stop();
  }
});

test("backend quarantines corrupt store files and keeps serving with empty recovered state", async () => {
  const backend = await startBackend({ rawDataFileText: "{ this is not valid json" });

  try {
    const listResponse = await fetch(`${backend.baseUrl}/api/jobs`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(listResponse.status, 200);
    const listBody = await listResponse.json();
    assert.deepEqual(listBody.jobs, []);
    assert.equal(listBody.persistence.persisted, false);
    assert.equal(listBody.persistence.reason, "corrupt_store_recovered");

    const files = await readdir(backend.workspace.tempDir);
    const hasCorruptBackup = files.some((name) => name.startsWith("jobs.json.corrupt-"));
    assert.equal(hasCorruptBackup, true);
  } finally {
    await backend.stop();
  }
});

test("backend persists jobs durably across restarts with no temporary file leakage", async () => {
  const firstBackend = await startBackend();

  try {
    const newJob = makeJob("job-durable-restart");
    const saveResponse = await fetch(`${firstBackend.baseUrl}/api/jobs/${encodeURIComponent(newJob.id)}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify(newJob)
    });

    assert.equal(saveResponse.status, 200);

    const fileAfterSave = JSON.parse(await readFile(firstBackend.workspace.dataFile, "utf8"));
    const savedIds = new Set((fileAfterSave.jobs || []).map((entry) => entry.job?.id));
    assert.equal(savedIds.has(newJob.id), true);

    const filesAfterSave = await readdir(firstBackend.workspace.tempDir);
    const hasTemporaryFile = filesAfterSave.some((name) => name.includes(".tmp-"));
    assert.equal(hasTemporaryFile, false);
  } finally {
    await firstBackend.stop({ cleanup: false });
  }

  const secondBackend = await startBackend({
    workspace: firstBackend.workspace,
    initializeDataFile: false
  });

  try {
    const findResponse = await fetch(`${secondBackend.baseUrl}/api/jobs/job-durable-restart`, {
      method: "GET",
      headers: authHeaders()
    });

    assert.equal(findResponse.status, 200);
    const body = await findResponse.json();
    assert.equal(body.job?.id, "job-durable-restart");
    assert.equal(body.persistence.persisted, true);
  } finally {
    await secondBackend.stop();
  }
});

