import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { reserveListeningPort } from "./helpers/reserved-port.js";

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startDemoServer() {
  const reserved = await reserveListeningPort();
  const port = reserved.port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["apps/web/server.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      TRADEFLOW_WEB_LISTEN_FD: "3"
    },
    stdio: ["ignore", "pipe", "pipe", reserved.handle]
  });
  await reserved.release();

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(
        `Demo server exited early (${child.exitCode}). stdout=${stdout} stderr=${stderr}`
      );
    }

    try {
      const response = await fetch(`${baseUrl}/index.html`);
      if (response.ok) {
        break;
      }
    } catch {
      // server still starting
    }
    await wait(50);
  }

  return {
    baseUrl,
    logs: () => ({ stdout, stderr }),
    async stop() {
      if (!child.killed) {
        child.kill();
      }
      await new Promise((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(resolve, 2_000);
      });
    }
  };
}

test("demo server serves signup and join without the .html suffix", async () => {
  const server = await startDemoServer();
  try {
    const signup = await fetch(`${server.baseUrl}/signup`);
    assert.equal(signup.status, 200);
    assert.match(await signup.text(), /Create your workspace/);
    const join = await fetch(`${server.baseUrl}/join`);
    assert.equal(join.status, 200);
    assert.match(await join.text(), /Join workspace/);
  } finally {
    await server.stop();
  }
});

test("demo server issues a public sms-consent session instead of 404ing", async () => {
  const server = await startDemoServer();

  try {
    const response = await fetch(`${server.baseUrl}/api/sms-consents/public`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(typeof body.token, "string");
    assert.ok(body.token.length > 0);
    assert.equal(body.smsConsent?.status, "requested");
  } finally {
    await server.stop();
  }
});

test("demo server lets a public-issued session submit consent", async () => {
  const server = await startDemoServer();

  try {
    const issueResponse = await fetch(`${server.baseUrl}/api/sms-consents/public`);
    assert.equal(issueResponse.status, 200);
    const issueBody = await issueResponse.json();
    assert.ok(issueBody.token);

    const submitResponse = await fetch(
      `${server.baseUrl}/api/sms-consents?token=${encodeURIComponent(issueBody.token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Alex Customer",
          mobile: "+15550001111",
          consent: "true"
        })
      }
    );

    assert.equal(submitResponse.status, 200);
    const submitBody = await submitResponse.json();
    assert.equal(submitBody.ok, true);
    assert.equal(submitBody.smsConsent?.status, "approved");
    assert.equal(submitBody.smsConsent?.requestedPhone, "+15550001111");
  } finally {
    await server.stop();
  }
});

test("demo server sends baseline security headers on HTML responses", async () => {
  const server = await startDemoServer();

  try {
    const response = await fetch(`${server.baseUrl}/index.html`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    const csp = response.headers.get("content-security-policy");
    assert.ok(csp);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/);
    assert.match(csp, /font-src 'self' https:\/\/fonts\.gstatic\.com/);
    assert.match(csp, /img-src 'self' blob: data:/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /base-uri 'self'/);
    assert.match(csp, /form-action 'self'/);
  } finally {
    await server.stop();
  }
});

test("demo server serves Blueprint Forge public tokens and brand mark assets", async () => {
  const server = await startDemoServer();

  try {
    const tokens = await fetch(`${server.baseUrl}/src/public-tokens.css`);
    assert.equal(tokens.status, 200);
    assert.match(tokens.headers.get("content-type") || "", /text\/css/);
    const tokensText = await tokens.text();
    assert.match(tokensText, /--accent:\s*#1f5c8b/i);
    assert.match(tokensText, /--font-display:\s*"Sora"/);

    const letter = await fetch(`${server.baseUrl}/src/public-letter.css`);
    assert.equal(letter.status, 200);
    assert.match(letter.headers.get("content-type") || "", /text\/css/);
    const letterText = await letter.text();
    assert.match(letterText, /@import\s+"\.\/public-tokens\.css"/);
    assert.match(letterText, /success-mark-pop/);

    const legal = await fetch(`${server.baseUrl}/src/public-legal.css`);
    assert.equal(legal.status, 200);
    const legalText = await legal.text();
    assert.match(legalText, /@import\s+"\.\/public-letter\.css"/);

    const mark = await fetch(`${server.baseUrl}/assets/brand/tradeflow-mark.svg`);
    assert.equal(mark.status, 200);
    assert.match(mark.headers.get("content-type") || "", /image\/svg\+xml/);
    const markText = await mark.text();
    assert.match(markText, /#1F5C8B/i);
    assert.match(markText, /#C56A27/i);
  } finally {
    await server.stop();
  }
});

test("demo server rejects dotfile and nested secret path traversal", async () => {
  const server = await startDemoServer();

  try {
    const topLevel = await fetch(`${server.baseUrl}/src/.env`);
    assert.equal(topLevel.status, 404);

    const nested = await fetch(`${server.baseUrl}/src/foo/.secret`);
    assert.equal(nested.status, 404);

    const assetsDotfile = await fetch(`${server.baseUrl}/assets/.env`);
    assert.equal(assetsDotfile.status, 404);
  } finally {
    await server.stop();
  }
});
