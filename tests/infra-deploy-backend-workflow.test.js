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
