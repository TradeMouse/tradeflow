import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const WORKFLOW_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".github",
  "workflows",
  "reliability-metrics-report.yml"
);

test("reliability metrics workflow actually runs the SLO gate script (previously only the report ran)", async () => {
  // Regression test: reliability-metrics-gate.mjs is the script that
  // enforces SLO thresholds and exits 1 on breach, but no workflow invoked
  // it -- only the neutered report step (continue-on-error, FAIL_ON_BREACH
  // disabled, `set +e`, explicit `exit 0`) ran, so there was no automated
  // SLO enforcement signal anywhere in CI.
  const source = await readFile(WORKFLOW_PATH, "utf8");

  assert.match(
    source,
    /npm run reliability:metrics-gate/,
    "expected a step that runs `npm run reliability:metrics-gate`"
  );

  const gateStepIndex = source.indexOf("npm run reliability:metrics-gate");
  assert.ok(gateStepIndex >= 0);
  const gateStepSource = source.slice(Math.max(0, gateStepIndex - 400), gateStepIndex + 400);

  assert.match(
    gateStepSource,
    /TRADEFLOW_METRICS_GATE_URL/,
    "expected the gate step to configure a metrics URL"
  );
  assert.match(
    gateStepSource,
    /TRADEFLOW_METRICS_GATE_TOKEN/,
    "expected the gate step to configure an auth token"
  );
});
