import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
const GATE_SCRIPT_PATH = resolve(
  REPO_ROOT,
  "apps/backend/scripts/reliability-metrics-gate.mjs"
);

const CLI_TIMEOUT_MS = 8_000;

const THRESHOLDS = Object.freeze({
  transcriptionFallbackRateMax: "20",
  transcriptionFailureRateMax: "10",
  extractionFailureRateMax: "10",
  sendSuccessRateMin: "90"
});

test("reliability metrics gate exits 0 when thresholds pass", async () => {
  const server = await startMetricsServer(buildPassingMetricsPayload());

  try {
    const result = await runMetricsGate(server.metricsUrl);
    assert.equal(result.exitCode, 0, formatFailure("expected pass exit code", result));
    assert.match(result.output, /Gate result:\s+PASS/i, formatFailure("expected PASS summary", result));
    assert.doesNotMatch(result.output, /\[FAIL\]/i, formatFailure("did not expect failing checks", result));
  } finally {
    await server.close();
  }
});

test("reliability metrics gate exits 1 for provider failure/fallback threshold breach", async () => {
  const server = await startMetricsServer(buildProviderFailureMetricsPayload());

  try {
    const result = await runMetricsGate(server.metricsUrl);
    assert.equal(result.exitCode, 1, formatFailure("expected provider-threshold failure exit code", result));
    assert.match(
      result.output,
      /\[FAIL\]\s+Transcription (fallback|failure) rate/i,
      formatFailure("expected provider failure class in output", result)
    );
    assert.match(result.output, /Gate result:\s+FAIL/i, formatFailure("expected FAIL summary", result));
  } finally {
    await server.close();
  }
});

test("reliability metrics gate surfaces a clear hint when the local-dev fallback token is rejected", async () => {
  // Regression test for a low-severity DX nit: when the real
  // TRADEFLOW_METRICS_GATE_TOKEN is unset, the script silently falls back to
  // "dev-local-token" and a real environment rejecting it just looked like
  // an unhelpful bare 401 with no indication that a fallback credential was
  // even in play.
  const server = await startUnauthorizedMetricsServer();

  try {
    const result = await runMetricsGate(server.metricsUrl, { unsetToken: true });
    assert.equal(result.exitCode, 1, formatFailure("expected failure exit code", result));
    assert.match(
      result.output,
      /TRADEFLOW_METRICS_GATE_TOKEN is not set/i,
      formatFailure("expected a hint about the missing token", result)
    );
  } finally {
    await server.close();
  }
});

test("reliability metrics gate exits 1 for send success rate threshold breach", async () => {
  const server = await startMetricsServer(buildSendFailureMetricsPayload());

  try {
    const result = await runMetricsGate(server.metricsUrl);
    assert.equal(result.exitCode, 1, formatFailure("expected send-threshold failure exit code", result));
    assert.match(
      result.output,
      /\[FAIL\]\s+Send success rate/i,
      formatFailure("expected send success-rate failure class in output", result)
    );
    assert.match(result.output, /Gate result:\s+FAIL/i, formatFailure("expected FAIL summary", result));
  } finally {
    await server.close();
  }
});

function buildPassingMetricsPayload() {
  return {
    service: "tradeflow-backend",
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
        success: 95,
        failure: 5,
        replayed: 1,
        successRate: 95
      }
    }
  };
}

function buildProviderFailureMetricsPayload() {
  return {
    service: "tradeflow-backend",
    metrics: {
      provider: {
        transcription: {
          total: 100,
          success: 55,
          failure: 45,
          fallback: 45,
          fallbackRate: 45
        },
        extraction: {
          total: 100,
          success: 95,
          failure: 5,
          fallback: 3,
          fallbackRate: 3
        }
      },
      send: {
        total: 100,
        success: 99,
        failure: 1,
        replayed: 0,
        successRate: 99
      }
    }
  };
}

function buildSendFailureMetricsPayload() {
  return {
    service: "tradeflow-backend",
    metrics: {
      provider: {
        transcription: {
          total: 100,
          success: 99,
          failure: 1,
          fallback: 1,
          fallbackRate: 1
        },
        extraction: {
          total: 100,
          success: 99,
          failure: 1,
          fallback: 1,
          fallbackRate: 1
        }
      },
      send: {
        total: 100,
        success: 60,
        failure: 40,
        replayed: 0,
        successRate: 60
      }
    }
  };
}

async function runMetricsGate(metricsUrl, { unsetToken = false } = {}) {
  const env = {
    ...process.env,
    TRADEFLOW_METRICS_GATE_URL: metricsUrl,
    TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FALLBACK_RATE_MAX:
      THRESHOLDS.transcriptionFallbackRateMax,
    TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FAILURE_RATE_MAX:
      THRESHOLDS.transcriptionFailureRateMax,
    TRADEFLOW_METRICS_GATE_EXTRACTION_FAILURE_RATE_MAX:
      THRESHOLDS.extractionFailureRateMax,
    TRADEFLOW_METRICS_GATE_SEND_SUCCESS_RATE_MIN:
      THRESHOLDS.sendSuccessRateMin
  };
  if (unsetToken) {
    delete env.TRADEFLOW_METRICS_GATE_TOKEN;
  }

  const child = spawn(process.execPath, [GATE_SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env,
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

async function startUnauthorizedMetricsServer() {
  const server = createServer((request, response) => {
    response.statusCode = 401;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ error: "unauthorized" }));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  assert.ok(address && typeof address === "object", "expected listening address");

  return {
    metricsUrl: `http://127.0.0.1:${address.port}/metrics`,
    async close() {
      server.close();
      await once(server, "close");
    }
  };
}

async function startMetricsServer(payload) {
  const server = createServer((request, response) => {
    if (request.method !== "GET") {
      response.statusCode = 405;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }

    response.statusCode = 200;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(payload));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  assert.ok(address && typeof address === "object", "expected listening address");

  return {
    metricsUrl: `http://127.0.0.1:${address.port}/metrics`,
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
