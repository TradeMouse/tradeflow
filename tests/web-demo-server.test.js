import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";

async function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const socket = createNetServer();
    socket.unref();
    socket.on("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      const port = typeof address === "object" && address ? address.port : 0;
      socket.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        if (!port) {
          reject(new Error("Could not allocate free port."));
          return;
        }
        resolve(port);
      });
    });
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startDemoServer() {
  const port = await allocateFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["apps/web/server.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  for (let attempt = 0; attempt < 80; attempt += 1) {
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
