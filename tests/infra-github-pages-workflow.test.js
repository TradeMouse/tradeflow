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
  "github-pages.yml"
);

test("github pages workflow blocks on Node CI before publishing (deploy was not gated on tests passing)", async () => {
  // Regression test: this workflow published apps/web on every push to main
  // with no dependency on node-tests.yml and no concurrency group, so a red
  // build (or two overlapping pushes) could still publish.
  const source = await readFile(WORKFLOW_PATH, "utf8");

  assert.match(
    source,
    /concurrency:\s*\n\s*group:\s*\S+/,
    "expected a concurrency group to prevent overlapping publishes"
  );

  const stepsIndex = source.indexOf("steps:");
  assert.ok(stepsIndex >= 0, "expected a steps: block");
  const stepsSource = source.slice(stepsIndex);

  const waitStepIndex = stepsSource.indexOf("Wait for Node CI to pass on this commit");
  assert.ok(waitStepIndex >= 0, "expected a step that waits for Node CI before publishing");

  const configureStepIndex = stepsSource.indexOf("Configure GitHub Pages");
  assert.ok(configureStepIndex >= 0, "expected the existing Configure GitHub Pages step to remain");

  assert.ok(
    waitStepIndex < configureStepIndex,
    "expected the Node CI wait step to run before the publish steps"
  );

  const waitStepSource = stepsSource.slice(waitStepIndex, configureStepIndex);
  assert.match(waitStepSource, /workflowFileName\s*=\s*"node-tests\.yml"/, "expected the step to poll the Node CI workflow by filename");
  assert.match(waitStepSource, /workflow_id:\s*workflowFileName/, "expected the step to pass the workflow filename to listWorkflowRuns");
  assert.match(waitStepSource, /conclusion\s*===\s*"success"/, "expected the step to require a successful conclusion");
  assert.match(waitStepSource, /core\.setFailed/, "expected the step to fail the job when CI didn't succeed");
  assert.match(source, /apps\/web\/signup\/index\.html/, "expected /signup to be published as a directory index");
  assert.match(source, /apps\/web\/join\/index\.html/, "expected /join to be published as a directory index");
});
