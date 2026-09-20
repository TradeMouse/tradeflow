import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
const SCRIPT_PATH = resolve(REPO_ROOT, "apps/backend/scripts/provider-rollout-dry-run.mjs");
const CLI_TIMEOUT_MS = 8_000;

async function runDryRun(env = {}) {
  const baseEnv = { ...process.env };
  delete baseEnv.TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP;
  delete baseEnv.TRADEFLOW_DEEPGRAM_API_KEY;
  delete baseEnv.TRADEFLOW_DEEPGRAM_URL;
  delete baseEnv.TRADEFLOW_OPENAI_API_KEY;
  delete baseEnv.TRADEFLOW_OPENAI_URL;

  const child = spawn(process.execPath, [SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env: {
      ...baseEnv,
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
  return [message, `exitCode=${result.exitCode}`, `output:\n${result.output}`].join("\n");
}

test("provider rollout dry run defaults allowLocalhostHttp to false, matching the runtime pipeline", async () => {
  // Regression test: this script's own URL-policy re-implementation used to
  // default allowLocalhostHttp to true against the runtime pipeline's false
  // default (provider-pipeline.js's resolveProviderUrlPolicy), so the
  // preflight's verdict on this check could read the opposite of the
  // actual, safer runtime behavior.
  const result = await runDryRun();

  assert.match(
    result.output,
    /URL policy:.*allowLocalhostHttp=false/,
    formatFailure("expected allowLocalhostHttp to default to false", result)
  );
  assert.match(
    result.output,
    /\[PASS\] Localhost HTTP exception is disabled for production\n\s+Detail: TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP resolves to false\./,
    formatFailure("expected the localhost-http-exception check to pass by default", result)
  );
});

test("provider rollout dry run rejects an https provider URL pointing at a private IP address", async () => {
  // Regression test: sanitizeUrl() in this script had no private-IP check at
  // all, so an https URL to a private/internal address (e.g. a
  // misconfigured TRADEFLOW_DEEPGRAM_URL pointing at an internal service)
  // was reported as accepted here even though provider-pipeline.js's real
  // isPrivateOrLocalAddress check would reject it at request time.
  const result = await runDryRun({
    TRADEFLOW_DEEPGRAM_API_KEY: "dg-test-key",
    TRADEFLOW_DEEPGRAM_URL: "https://10.0.0.5/v1/listen"
  });

  assert.match(
    result.output,
    /\[FAIL\] Transcription provider configuration is ready/,
    formatFailure("expected the private-IP Deepgram URL to be rejected", result)
  );
  assert.match(
    result.output,
    /url_rejected_by_policy|Deepgram/i,
    formatFailure("expected a policy-rejection detail", result)
  );
  // The local preflight analysis and the real pipeline's readiness snapshot
  // must agree -- this is exactly the check that would previously catch a
  // drift between this script and the runtime, but only if both sides
  // actually reject the same URL.
  assert.match(
    result.output,
    /\[PASS\] Provider readiness snapshot agrees with local preflight analysis/,
    formatFailure("expected the dry run's verdict to agree with the real pipeline", result)
  );
});

test("provider rollout dry run accepts a normal https provider URL", async () => {
  const result = await runDryRun({
    TRADEFLOW_DEEPGRAM_API_KEY: "dg-test-key",
    TRADEFLOW_OPENAI_API_KEY: "sk-test-key"
  });

  assert.match(
    result.output,
    /\[PASS\] Transcription provider configuration is ready/,
    formatFailure("expected the default Deepgram URL to be accepted", result)
  );
  assert.match(
    result.output,
    /\[PASS\] Extraction provider configuration is ready/,
    formatFailure("expected the default OpenAI URL to be accepted", result)
  );
});
