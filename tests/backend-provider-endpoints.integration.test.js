import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

async function startBackend({
  seedJobs = [],
  rawDataFileText = null,
  workspace = null,
  initializeDataFile = true,
  envOverrides = {}
} = {}) {
  const tempDir = workspace?.tempDir || await mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
  const dataFile = workspace?.dataFile || join(tempDir, "jobs.json");

  if (initializeDataFile) {
    if (typeof rawDataFileText === "string") {
      await writeFile(dataFile, rawDataFileText, "utf8");
    } else {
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
    }
  }

  const port = 4700 + Math.floor(Math.random() * 800);
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["backend/src/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...envOverrides,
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
    workspace: {
      tempDir,
      dataFile
    },
    async stop({ cleanup = true } = {}) {
      if (!child.killed) {
        child.kill();
      }
      await waitForExit(child);
      if (cleanup) {
        await rm(tempDir, { recursive: true, force: true });
      }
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
        address: "900 Hidden Lane"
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
    assert.equal(stored.job.rawTranscript === newJob.rawTranscript, false);
    assert.equal(stored.job.customer.phone.startsWith("enc_v1:"), true);
    assert.equal(stored.job.customer.address.startsWith("enc_v1:"), true);
    assert.equal(stored.job.rawTranscript.startsWith("enc_v1:"), true);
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
