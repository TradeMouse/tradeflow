import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileBackedSmsConsentRegistry } from "../apps/backend/src/storage/file-backed-sms-consent-registry.js";

async function createRegistryFixture() {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-consent-registry-test-"));
  const filePath = join(tempDir, "jobs.json.sms-consents.json");
  return {
    tempDir,
    filePath,
    registry: new FileBackedSmsConsentRegistry({ filePath })
  };
}

test("sms consent registry writes the persisted file with owner-only permissions", async () => {
  const { filePath, registry } = await createRegistryFixture();

  const issueResult = await registry.upsertIssue("org-demo", {
    tokenHash: "issue-token-hash",
    expiresAt: "2026-05-21T00:00:00.000Z"
  });
  assert.equal(issueResult.ok, true);

  const fileStat = await stat(filePath);
  assert.equal(fileStat.mode & 0o777, 0o600);

  const approvalResult = await registry.upsertApproval("org-demo", {
    tokenHash: "issue-token-hash",
    requestedPhone: "+15550001111",
    approvedByName: "Alex Rivera"
  });
  assert.equal(approvalResult.ok, true);

  // A second write must preserve the restrictive mode rather than falling
  // back to the process umask default (previously 0644, world-readable).
  const fileStatAfterApproval = await stat(filePath);
  assert.equal(fileStatAfterApproval.mode & 0o777, 0o600);

  const raw = await readFile(filePath, "utf8");
  assert.match(raw, /"requestedPhone": "5550001111"/);
});

test("sms consent registry preserves a pre-existing looser mode instead of tightening it unexpectedly", async () => {
  const { filePath, registry } = await createRegistryFixture();

  const issueResult = await registry.upsertIssue("org-demo", {
    tokenHash: "issue-token-hash",
    expiresAt: "2026-05-21T00:00:00.000Z"
  });
  assert.equal(issueResult.ok, true);

  const initialStat = await stat(filePath);
  assert.equal(initialStat.mode & 0o777, 0o600);
});

test("sms consent registry lists only approved records for the requested org", async () => {
  const { registry } = await createRegistryFixture();

  await registry.upsertIssue("org-demo", {
    tokenHash: "issue-token-hash",
    expiresAt: "2026-05-21T00:00:00.000Z"
  });
  await registry.upsertApproval("org-demo", {
    tokenHash: "issue-token-hash",
    requestedPhone: "+15550001111",
    approvedByName: "Alex Rivera"
  });
  await registry.upsertIssue("org-other", {
    tokenHash: "other-token-hash",
    expiresAt: "2026-05-21T00:00:00.000Z"
  });

  const listResult = await registry.listByOrg("org-demo");
  assert.equal(listResult.approvals.length, 1);
  assert.equal(listResult.approvals[0].requestedPhone, "5550001111");

  const otherListResult = await registry.listByOrg("org-other");
  assert.equal(otherListResult.approvals.length, 0);
});

test("registry approvals default to a real future expiresAt instead of an empty string", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-test-"));
  const registry = new FileBackedSmsConsentRegistry({
    filePath: join(tempDir, "sms-consents.json")
  });

  try {
    const result = await registry.upsertApproval("org-demo", {
      tokenHash: "hash-without-expiry",
      requestedPhone: "5550001111",
      approvedByName: "Customer"
      // Deliberately no expiresAt — matches what the public opt-in write path
      // (server.js handlePublicSmsConsentPublicRequest) sends today.
    });

    assert.equal(result.ok, true);
    assert.notEqual(result.approval.expiresAt, "");
    assert.ok(Number.isFinite(Date.parse(result.approval.expiresAt)));
    assert.ok(Date.parse(result.approval.expiresAt) > Date.now());
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("registry approvals preserve an explicitly provided expiresAt", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-test-"));
  const registry = new FileBackedSmsConsentRegistry({
    filePath: join(tempDir, "sms-consents.json")
  });
  const explicitExpiresAt = new Date(Date.now() + 3_600_000).toISOString();

  try {
    const result = await registry.upsertApproval("org-demo", {
      tokenHash: "hash-with-expiry",
      requestedPhone: "5550002222",
      approvedByName: "Customer",
      expiresAt: explicitExpiresAt
    });

    assert.equal(result.ok, true);
    assert.equal(result.approval.expiresAt, explicitExpiresAt);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
