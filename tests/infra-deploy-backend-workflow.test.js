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
  "deploy-backend-gcp-vm.yml"
);

test("backend deploy workflow triggers on apps/web changes (serves the real consent/sign-off pages)", async () => {
  // Regression test for a critical production defect: the backend Dockerfile
  // bakes apps/web/signoff.html, sms-consent.html, and apps/web/src into the
  // deployed image and serves them as the real customer-facing A2P 10DLC
  // consent/sign-off pages, but this workflow's push path filter only
  // watched apps/backend/**, packages/**, deploy/vps-caddy/**, and the
  // lockfiles - so a compliance-copy fix to apps/web/** never triggered a
  // deploy, and production kept serving stale, pre-remediation consent copy.
  const source = await readFile(WORKFLOW_PATH, "utf8");

  const pushBlockMatch = source.match(/push:\n([\s\S]*?)\n\S/);
  assert.ok(pushBlockMatch, "expected a push: trigger block in the workflow");

  const pathsBlockMatch = pushBlockMatch[1].match(/paths:\n([\s\S]*)/);
  assert.ok(pathsBlockMatch, "expected a paths: filter under the push trigger");

  const pathEntries = pathsBlockMatch[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).replace(/^["']|["']$/g, ""));

  assert.ok(
    pathEntries.includes("apps/backend/**"),
    "expected the existing apps/backend/** path filter to remain"
  );
  assert.ok(
    pathEntries.includes("apps/web/**"),
    `expected apps/web/** in the deploy path filter, got: ${JSON.stringify(pathEntries)}`
  );
});

test("backend deploy workflow blocks on Node CI before deploying (deploy was not gated on tests passing)", async () => {
  // Regression test: node-tests.yml and this workflow used to be fully
  // independent -- a push to main started this deploy at the same time CI
  // started, so a red build could still deploy.
  const source = await readFile(WORKFLOW_PATH, "utf8");

  assert.match(
    source,
    /actions:\s*read/,
    "expected `actions: read` permission needed to poll workflow run status"
  );

  const stepsIndex = source.indexOf("steps:");
  assert.ok(stepsIndex >= 0, "expected a steps: block");
  const stepsSource = source.slice(stepsIndex);

  const waitStepIndex = stepsSource.indexOf("Wait for Node CI to pass on this commit");
  assert.ok(waitStepIndex >= 0, "expected a step that waits for Node CI before deploying");

  const validateStepIndex = stepsSource.indexOf("Validate deployment inputs");
  assert.ok(validateStepIndex >= 0, "expected the existing input-validation step to remain");

  assert.ok(
    waitStepIndex < validateStepIndex,
    "expected the Node CI wait step to run before deployment steps"
  );

  const waitStepSource = stepsSource.slice(waitStepIndex, validateStepIndex);
  assert.match(waitStepSource, /workflowFileName\s*=\s*"node-tests\.yml"/, "expected the step to poll the Node CI workflow by filename");
  assert.match(waitStepSource, /workflow_id:\s*workflowFileName/, "expected the step to pass the workflow filename to listWorkflowRuns");
  assert.match(waitStepSource, /conclusion\s*===\s*"success"/, "expected the step to require a successful conclusion");
  assert.match(waitStepSource, /core\.setFailed/, "expected the step to fail the job when CI didn't succeed");
});
