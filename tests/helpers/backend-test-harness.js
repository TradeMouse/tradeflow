import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveListeningPort } from "./reserved-port.js";

export const TEST_AUTH_TOKEN_MAP = JSON.stringify({
  "dev-local-token": { orgId: "org-demo", userId: "user-dev" },
  "dev-other-token": { orgId: "org-other", userId: "user-other" }
});

export async function startBackend({
  seedJobs = [],
  rawDataFileText = null,
  workspace = null,
  initializeDataFile = true,
  seedBilling = true,
  envOverrides = {}
} = {}) {
  const tempDir = workspace?.tempDir || await mkdtempBackendWorkspace();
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

  if (seedBilling) {
    const billingFile = `${dataFile}.billing.json`;
    await writeFile(
      billingFile,
      JSON.stringify({
        version: 1,
        orgs: [{
          orgId: "org-demo",
          billingStatus: "free",
          planId: "free",
          seatLimit: 2,
          smsIncludedMonthly: 100,
          signupUserId: "user-dev",
          orgDisplayName: "Demo",
          members: []
        }],
        pendingSignups: []
      }, null, 2),
      "utf8"
    );
  }

  // Hold the listening socket open and hand the fd to the child so nothing
  // else can steal the port between allocation and child.listen() (C-16).
  const reserved = await reserveListeningPort();
  const port = reserved.port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["apps/backend/src/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TRADEFLOW_AUTH_TOKENS: TEST_AUTH_TOKEN_MAP,
      TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS: "false",
      ...envOverrides,
      TRADEFLOW_BACKEND_PORT: String(port),
      TRADEFLOW_BACKEND_LISTEN_FD: "3",
      TRADEFLOW_BACKEND_DATA_FILE: dataFile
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

  try {
    await waitForHealth(baseUrl, { child, getLogs: () => ({ stdout, stderr }) });
  } catch (error) {
    if (!child.killed) {
      child.kill();
    }
    throw error;
  }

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

export function authHeaders({ token = "dev-local-token", orgId = "org-demo" } = {}) {
  return {
    Authorization: `Bearer ${token}`,
    "x-tradeflow-org": orgId,
    "Content-Type": "application/json"
  };
}

export function sessionHeaders({ accessToken, orgId = "org-demo" } = {}) {
  return {
    Authorization: `Bearer ${accessToken}`,
    "x-tradeflow-org": orgId,
    "Content-Type": "application/json"
  };
}

async function mkdtempBackendWorkspace() {
  return mkdtemp(join(tmpdir(), "tradeflow-backend-test-"));
}

async function waitForHealth(baseUrl, { child, getLogs } = {}) {
  for (let i = 0; i < 80; i += 1) {
    if (child && child.exitCode !== null) {
      throw new Error(
        `Backend process exited early (code ${child.exitCode}) before becoming healthy at ${baseUrl}.\n` +
        formatCapturedLogs(getLogs)
      );
    }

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

  throw new Error(`Timed out waiting for backend at ${baseUrl}.\n${formatCapturedLogs(getLogs)}`);
}

function formatCapturedLogs(getLogs) {
  const { stdout, stderr } = typeof getLogs === "function" ? getLogs() : {};
  return `stdout:\n${stdout || "<empty>"}\nstderr:\n${stderr || "<empty>"}`;
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(child) {
  if (child.exitCode !== null) {
    return;
  }

  await new Promise((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(resolve, 2_000);
  });
}
