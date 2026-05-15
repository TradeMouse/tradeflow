import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

function makeJob(id, overrides = {}) {
  return {
    id,
    customer: {
      name: "Seed Customer",
      phone: "555-0101",
      address: "10 Oak Street"
    },
    tradeType: "Plumbing",
    laborRate: 95,
    rawTranscript: "Initial transcript",
    photos: [],
    status: "draft",
    summary: "",
    lineItems: [],
    recommendedFollowUp: "",
    customerMessage: "",
    createdAt: "2026-05-14T00:00:00.000Z",
    ...overrides
  };
}

async function startBackend({ seedJobs = [] } = {}) {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const dataFile = join(tempDir, "jobs.json");
  await writeFile(
    dataFile,
    JSON.stringify(
      {
        version: 1,
        jobs: seedJobs.map((job) => ({
          orgId: "org-demo",
          job,
          updatedAt: "2026-05-14T00:00:00.000Z"
        }))
      },
      null,
      2
    ),
    "utf8"
  );

  const port = 4700 + Math.floor(Math.random() * 800);
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["backend/src/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TRADEFLOW_BACKEND_PORT: String(port),
      TRADEFLOW_BACKEND_DATA_FILE: dataFile
    },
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

  await waitForHealth(baseUrl);

  return {
    baseUrl,
    async stop() {
      if (!child.killed) {
        child.kill();
      }
      await waitForExit(child);
      await rm(tempDir, { recursive: true, force: true });
    },
    logs() {
      return { stdout, stderr };
    }
  };
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // server still starting
    }

    await wait(50);
  }

  throw new Error(`Timed out waiting for backend at ${baseUrl}`);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(child) {
  if (child.exitCode !== null) {
    return;
  }

  await new Promise((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(() => resolve(), 2_000);
  });
}

function authHeaders({ token = "dev-local-token", orgId = "org-demo" } = {}) {
  return {
    Authorization: `Bearer ${token}`,
    "x-tradeflow-org": orgId,
    "Content-Type": "application/json"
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
