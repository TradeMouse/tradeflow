import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
const REPORT_SCRIPT_PATH = resolve(
  REPO_ROOT,
  "apps/backend/scripts/reliability-metrics-report.mjs"
);
const CLI_TIMEOUT_MS = 8_000;

test("reliability metrics report writes json and markdown artifacts", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "tradeflow-metrics-report-"));
  const server = await startMetricsServer(buildPassingPayload());

  try {
    const result = await runReportScript({
      metricsUrl: server.metricsUrl,
      outputDirectory: outputDir
    });

    assert.equal(result.exitCode, 0, formatFailure("expected report command to succeed", result));
    assert.match(result.output, /JSON report written:/i, formatFailure("expected JSON output path", result));
    assert.match(
      result.output,
      /Markdown report written:/i,
      formatFailure("expected markdown output path", result)
    );

    const entries = await readdir(outputDir);
    const jsonFiles = entries.filter((entry) => entry.endsWith(".json"));
    const markdownFiles = entries.filter((entry) => entry.endsWith(".md"));
    assert.equal(jsonFiles.length, 1, `expected one json report file in ${outputDir}`);
    assert.equal(markdownFiles.length, 1, `expected one markdown report file in ${outputDir}`);

    const payloadRaw = await readFile(join(outputDir, jsonFiles[0]), "utf8");
    const payload = JSON.parse(payloadRaw);
    assert.equal(payload.summary.status, "OK");
    assert.equal(payload.summary.requiredBreaches, 0);
    assert.equal(payload.kpis.sendSuccessRate, 99);
    assert.ok(Array.isArray(payload.checks) && payload.checks.length >= 4);
  } finally {
    await server.close();
  }
});



test("reliability metrics report only sends auth headers to metrics endpoint", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "tradeflow-metrics-report-headers-"));
  const server = await startMetricsServer(buildPassingPayload());

  try {
    const result = await runReportScript({
      metricsUrl: server.metricsUrl,
      outputDirectory: outputDir
    });

    assert.equal(result.exitCode, 0, formatFailure("expected report command to succeed", result));

    assert.match(server.requests.metrics.authorization || "", /^Bearer\s+/i);
    assert.equal(server.requests.metrics["x-tradeflow-org"], "org-demo");
    assert.equal(server.requests.health.authorization, undefined);
    assert.equal(server.requests.health["x-tradeflow-org"], undefined);
    assert.equal(server.requests.ready.authorization, undefined);
    assert.equal(server.requests.ready["x-tradeflow-org"], undefined);
  } finally {
    await server.close();
  }
});

test("reliability metrics report exits 1 when fail-on-breach is enabled and thresholds are breached", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "tradeflow-metrics-report-breach-"));
  const server = await startMetricsServer(buildBreachPayload());

  try {
    const result = await runReportScript({
      metricsUrl: server.metricsUrl,
      outputDirectory: outputDir,
      extraEnv: {
        TRADEFLOW_METRICS_REPORT_FAIL_ON_BREACH: "true",
        TRADEFLOW_METRICS_REPORT_SEND_SUCCESS_RATE_MIN: "99"
      }
    });

    assert.equal(result.exitCode, 1, formatFailure("expected fail-on-breach exit", result));
    assert.match(result.output, /Summary status:\s+BREACH/i, formatFailure("expected BREACH summary", result));

    const entries = await readdir(outputDir);
    const jsonFiles = entries.filter((entry) => entry.endsWith(".json"));
    assert.equal(jsonFiles.length, 1, `expected one json report artifact in ${outputDir}`);
  } finally {
    await server.close();
  }
});

test("reliability metrics report treats a missing metrics bucket as unavailable, not healthy", async () => {
  // Regression test: previously an absent bucket computed 0% failure /
  // 100% send success from *no data at all*, so this report could exit 0
  // in exactly the situation reliability-metrics-gate.mjs (which treats a
  // missing bucket as NaN and fails closed) would exit 1.
  const outputDir = await mkdtemp(join(tmpdir(), "tradeflow-metrics-report-missing-"));
  const missingBucketsPayload = buildPassingPayload();
  missingBucketsPayload.metrics.metrics = {
    // provider/send/http are entirely absent from the snapshot.
  };
  const server = await startMetricsServer(missingBucketsPayload);

  try {
    const result = await runReportScript({
      metricsUrl: server.metricsUrl,
      outputDirectory: outputDir,
      extraEnv: {
        TRADEFLOW_METRICS_REPORT_FAIL_ON_BREACH: "true"
      }
    });

    assert.equal(result.exitCode, 1, formatFailure("expected missing-data to fail closed", result));
    assert.match(result.output, /Summary status:\s+BREACH/i, formatFailure("expected BREACH summary", result));

    const entries = await readdir(outputDir);
    const jsonFiles = entries.filter((entry) => entry.endsWith(".json"));
    assert.equal(jsonFiles.length, 1, `expected one json report artifact in ${outputDir}`);
    const payload = JSON.parse(await readFile(join(outputDir, jsonFiles[0]), "utf8"));

    assert.equal(payload.summary.status, "BREACH");
    assert.equal(payload.kpis.sendSuccessRate, null);
    assert.equal(payload.kpis.transcriptionFailureRate, null);
    for (const check of payload.checks.filter((entry) => entry.required)) {
      assert.equal(check.status, "FAIL", formatFailure(`expected ${check.label} to fail on missing data`, result));
    }
  } finally {
    await server.close();
  }
});

function buildPassingPayload() {
  return {
    health: {
      ok: true,
      service: "tradeflow-backend",
      time: "2026-05-27T00:00:00.000Z",
      persistenceStrictMode: false,
      persistence: {
        persisted: true
      },
      providerReadiness: {
        strictMode: true,
        ready: true
      }
    },
    ready: {
      ready: true,
      service: "tradeflow-backend",
      time: "2026-05-27T00:00:00.000Z",
      persistenceStrictMode: false,
      persistence: {
        persisted: true
      },
      providerReadiness: {
        strictMode: true,
        ready: true
      }
    },
    metrics: {
      service: "tradeflow-backend",
      time: "2026-05-27T00:00:00.000Z",
      metrics: {
        provider: {
          transcription: {
            total: 100,
            success: 95,
            failure: 5,
            fallback: 10,
            fallbackRate: 10
          },
          extraction: {
            total: 100,
            success: 95,
            failure: 5,
            fallback: 7,
            fallbackRate: 7
          }
        },
        send: {
          total: 100,
          success: 99,
          failure: 1,
          replayed: 2,
          successRate: 99
        },
        http: {
          "POST /api/jobs/:id/send": {
            total: 10,
            avgDurationMs: 120,
            maxDurationMs: 200,
            statusCounts: {
              "200": 10
            }
          }
        }
      }
    }
  };
}

function buildBreachPayload() {
  return {
    ...buildPassingPayload(),
    metrics: {
      ...buildPassingPayload().metrics,
      metrics: {
        ...buildPassingPayload().metrics.metrics,
        send: {
          total: 100,
          success: 90,
          failure: 10,
          replayed: 0,
          successRate: 90
        }
      }
    }
  };
}

async function runReportScript({ metricsUrl, outputDirectory, extraEnv = {} }) {
  const child = spawn(process.execPath, [REPORT_SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      TRADEFLOW_METRICS_REPORT_URL: metricsUrl,
      TRADEFLOW_METRICS_REPORT_OUTPUT_DIR: outputDirectory,
      TRADEFLOW_METRICS_REPORT_TOKEN: "dev-local-token",
      TRADEFLOW_METRICS_REPORT_ORG_ID: "org-demo",
      ...extraEnv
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

  const timeout = setTimeout(() => {
    child.kill();
  }, CLI_TIMEOUT_MS);
  timeout.unref();

  const [code, signal] = await once(child, "exit");
  clearTimeout(timeout);

  return {
    exitCode: typeof code === "number" ? code : 1,
    signal: signal || null,
    output: `${stdout}\n${stderr}`.trim()
  };
}

async function startMetricsServer(payload) {
  const requests = {
    metrics: {},
    health: {},
    ready: {}
  };

  const server = createServer((request, response) => {
    const pathname = new URL(request.url || "/", "http://localhost").pathname;
    response.setHeader("x-tradeflow-request-id", "req-metrics-report-test");
    response.setHeader("content-type", "application/json");

    if (request.method !== "GET") {
      response.statusCode = 405;
      response.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }

    if (pathname === "/health") {
      requests.health = { ...request.headers };
      response.statusCode = 200;
      response.end(JSON.stringify(payload.health));
      return;
    }

    if (pathname === "/health/ready") {
      requests.ready = { ...request.headers };
      response.statusCode = payload.ready?.ready ? 200 : 503;
      response.end(JSON.stringify(payload.ready));
      return;
    }

    if (pathname === "/metrics") {
      requests.metrics = { ...request.headers };
      response.statusCode = 200;
      response.end(JSON.stringify(payload.metrics));
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not_found" }));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  assert.ok(address && typeof address === "object", "expected listening address");

  return {
    metricsUrl: `http://127.0.0.1:${address.port}/metrics`,
    requests,
    async close() {
      server.close();
      await once(server, "close");
    }
  };
}

function formatFailure(message, result) {
  return [
    message,
    `exitCode=${result.exitCode}`,
    `signal=${result.signal || "none"}`,
    result.output ? `output:\n${result.output}` : "output: <empty>"
  ].join("\n");
}
