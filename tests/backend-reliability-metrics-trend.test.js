import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
const TREND_SCRIPT_PATH = resolve(
  REPO_ROOT,
  "apps/backend/scripts/reliability-metrics-trend.mjs"
);
const CLI_TIMEOUT_MS = 8_000;

test("reliability metrics trend reports steady status when deltas are within tolerance", async () => {
  const reportsDir = await mkdtemp(join(tmpdir(), "tradeflow-metrics-trend-steady-"));
  await writeReport(reportsDir, "reliability-report-20260527-010000Z.json", {
    sendSuccessRate: 99.2,
    transcriptionFallbackRate: 10,
    transcriptionFailureRate: 2,
    extractionFailureRate: 1.5,
    http5xxRate: 0.1
  });
  await writeReport(reportsDir, "reliability-report-20260527-020000Z.json", {
    sendSuccessRate: 99.1,
    transcriptionFallbackRate: 10.15,
    transcriptionFailureRate: 2.1,
    extractionFailureRate: 1.45,
    http5xxRate: 0.15
  });

  const result = await runTrendScript({
    env: {
      TRADEFLOW_METRICS_TREND_DIR: reportsDir
    }
  });

  assert.equal(result.exitCode, 0, formatFailure("expected steady comparison to succeed", result));
  assert.match(result.output, /Status:\s+STEADY/i, formatFailure("expected STEADY status", result));
  assert.match(result.output, /sendSuccessRate:\s+-0\.10 pp/i, formatFailure("expected send delta", result));
  assert.match(result.output, /http5xxRate:\s+\+0\.05 pp/i, formatFailure("expected http5xx delta", result));
});

test("reliability metrics trend exits 1 on regression when fail-on-regression is enabled", async () => {
  const reportsDir = await mkdtemp(join(tmpdir(), "tradeflow-metrics-trend-regression-"));
  const previousPath = await writeReport(reportsDir, "reliability-report-20260527-010000Z.json", {
    sendSuccessRate: 99.5,
    transcriptionFallbackRate: 8,
    transcriptionFailureRate: 1,
    extractionFailureRate: 1,
    http5xxRate: 0.05
  });
  const latestPath = await writeReport(reportsDir, "reliability-report-20260527-020000Z.json", {
    sendSuccessRate: 98.9,
    transcriptionFallbackRate: 8.6,
    transcriptionFailureRate: 1.4,
    extractionFailureRate: 1.3,
    http5xxRate: 0.4
  });

  const result = await runTrendScript({
    env: {
      TRADEFLOW_METRICS_TREND_LATEST_FILE: latestPath,
      TRADEFLOW_METRICS_TREND_PREVIOUS_FILE: previousPath,
      TRADEFLOW_METRICS_TREND_FAIL_ON_REGRESSION: "true"
    }
  });

  assert.equal(result.exitCode, 1, formatFailure("expected fail-on-regression exit", result));
  assert.match(result.output, /Status:\s+REGRESSION/i, formatFailure("expected REGRESSION status", result));
});

async function writeReport(directory, fileName, kpis) {
  const path = join(directory, fileName);
  const payload = {
    generatedAt: "2026-05-27T00:00:00.000Z",
    kpis
  };
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return path;
}

async function runTrendScript({ env = {} } = {}) {
  const child = spawn(process.execPath, [TREND_SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...env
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

function formatFailure(message, result) {
  return [
    message,
    `exitCode=${result.exitCode}`,
    `signal=${result.signal || "none"}`,
    result.output ? `output:\n${result.output}` : "output: <empty>"
  ].join("\n");
}
