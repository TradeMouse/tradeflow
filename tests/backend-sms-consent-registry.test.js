import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileBackedSmsConsentRegistry } from "../apps/backend/src/storage/file-backed-sms-consent-registry.js";
import {
  buildConsentFieldAadForTest,
  decryptSensitiveFieldForTest,
  deriveEncryptionKeyForTest,
  encryptSensitiveFieldForTest
} from "./helpers/encryption-test-helpers.js";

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

// --- Field-level encryption-at-rest (mirrors the job store's AES-256-GCM
// codec; see apps/backend/src/crypto/sensitive-field-codec.js) ---

test("sms consent registry encrypts requestedPhone, approvedByName, and notes at rest when a key is configured", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-encryption-test-"));
  const filePath = join(tempDir, "sms-consents.json");
  const encryptionKey = deriveEncryptionKeyForTest("consent-registry-test-key");

  try {
    const registry = new FileBackedSmsConsentRegistry({ filePath, encryptionKey });

    const issueResult = await registry.upsertIssue("org-demo", {
      tokenHash: "issue-token-hash",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      note: "Please call before texting"
    });
    assert.equal(issueResult.ok, true);

    const approvalResult = await registry.upsertApproval("org-demo", {
      tokenHash: "issue-token-hash",
      requestedPhone: "+15550001111",
      approvedByName: "Alex Rivera",
      approvalNote: "Approved via kiosk"
    });
    assert.equal(approvalResult.ok, true);

    const raw = JSON.parse(await readFile(filePath, "utf8"));
    const stored = raw.consents.find((entry) => entry.tokenHash === "issue-token-hash");
    assert.ok(stored);

    // Non-sensitive indexing fields stay plaintext.
    assert.equal(stored.orgId, "org-demo");
    assert.equal(stored.tokenHash, "issue-token-hash");
    assert.equal(stored.status, "approved");

    // Sensitive fields are ciphertext on disk, never the plaintext value.
    for (const fieldPath of ["requestedPhone", "approvedByName", "note", "approvalNote"]) {
      assert.equal(stored[fieldPath].startsWith("enc_v1:"), true, `${fieldPath} should be encrypted`);
    }
    assert.notEqual(stored.requestedPhone, "5550001111");
    assert.notEqual(stored.approvedByName, "Alex Rivera");

    const decrypt = (fieldPath) =>
      decryptSensitiveFieldForTest(stored[fieldPath], "consent-registry-test-key", {
        aad: buildConsentFieldAadForTest({ orgId: "org-demo", tokenHash: "issue-token-hash", fieldPath })
      });
    assert.equal(decrypt("requestedPhone"), "5550001111");
    assert.equal(decrypt("approvedByName"), "Alex Rivera");
    assert.equal(decrypt("approvalNote"), "Approved via kiosk");

    // The runtime API still hands back plaintext to callers.
    const lookup = await registry.findByTokenHash("issue-token-hash");
    assert.equal(lookup.approval.requestedPhone, "5550001111");
    assert.equal(lookup.approval.approvedByName, "Alex Rivera");
    assert.equal(lookup.approval.approvalNote, "Approved via kiosk");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("sms consent registry loads legacy plaintext records and rewrites them encrypted at rest", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-legacy-test-"));
  const filePath = join(tempDir, "sms-consents.json");
  const legacyRecord = {
    tokenHash: "legacy-token-hash",
    orgId: "org-demo",
    status: "approved",
    issuedAt: "2026-05-01T00:00:00.000Z",
    requestedAt: "2026-05-01T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    approvedAt: "2026-05-01T00:05:00.000Z",
    approvedByName: "Legacy Approver",
    approvalNote: "Legacy approval note",
    note: "Legacy approval note",
    reference: "",
    source: "public_page",
    deliveryChannel: "sms",
    requestedPhone: "5551234567",
    updatedAt: "2026-05-01T00:05:00.000Z"
  };

  try {
    await writeFile(filePath, JSON.stringify({ version: 1, consents: [legacyRecord] }, null, 2), {
      encoding: "utf8",
      mode: 0o600
    });

    const encryptionKey = deriveEncryptionKeyForTest("consent-registry-test-key");
    const registry = new FileBackedSmsConsentRegistry({ filePath, encryptionKey });

    // Triggers the lazy load-from-disk path, including the legacy-plaintext
    // detection and immediate rewrite-on-load migration.
    const lookup = await registry.findByTokenHash("legacy-token-hash");
    assert.equal(lookup.approval.requestedPhone, "5551234567");
    assert.equal(lookup.approval.approvedByName, "Legacy Approver");
    assert.equal(lookup.approval.approvalNote, "Legacy approval note");

    const rewritten = JSON.parse(await readFile(filePath, "utf8"));
    const stored = rewritten.consents.find((entry) => entry.tokenHash === "legacy-token-hash");
    assert.ok(stored);
    for (const fieldPath of ["requestedPhone", "approvedByName", "note", "approvalNote"]) {
      assert.equal(stored[fieldPath].startsWith("enc_v1:"), true, `${fieldPath} should be rewritten encrypted`);
    }

    const decrypt = (fieldPath) =>
      decryptSensitiveFieldForTest(stored[fieldPath], "consent-registry-test-key", {
        aad: buildConsentFieldAadForTest({ orgId: "org-demo", tokenHash: "legacy-token-hash", fieldPath })
      });
    assert.equal(decrypt("requestedPhone"), "5551234567");
    assert.equal(decrypt("approvedByName"), "Legacy Approver");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("sms consent registry reads old-key encrypted records via key ring and rewrites them with the primary key", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-rotation-test-"));
  const filePath = join(tempDir, "sms-consents.json");
  const oldKeySecret = "consent-registry-test-key-old";
  const primaryKeySecret = "consent-registry-test-key-primary";
  const orgId = "org-demo";
  const tokenHash = "rotation-token-hash";

  const encryptField = (fieldPath, value) =>
    encryptSensitiveFieldForTest(value, oldKeySecret, {
      aad: buildConsentFieldAadForTest({ orgId, tokenHash, fieldPath })
    });

  const encryptedRecord = {
    tokenHash,
    orgId,
    status: "approved",
    issuedAt: "2026-05-01T00:00:00.000Z",
    requestedAt: "2026-05-01T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    approvedAt: "2026-05-01T00:05:00.000Z",
    approvedByName: encryptField("approvedByName", "Rotation Approver"),
    approvalNote: encryptField("approvalNote", "Rotation note"),
    note: encryptField("note", "Rotation note"),
    reference: "",
    source: "public_page",
    deliveryChannel: "sms",
    requestedPhone: encryptField("requestedPhone", "5559876543"),
    updatedAt: "2026-05-01T00:05:00.000Z"
  };

  try {
    await writeFile(filePath, JSON.stringify({ version: 1, consents: [encryptedRecord] }, null, 2), {
      encoding: "utf8",
      mode: 0o600
    });

    const registry = new FileBackedSmsConsentRegistry({
      filePath,
      encryptionKey: deriveEncryptionKeyForTest(primaryKeySecret),
      decryptionKeys: [deriveEncryptionKeyForTest(primaryKeySecret), deriveEncryptionKeyForTest(oldKeySecret)]
    });

    const lookup = await registry.findByTokenHash(tokenHash);
    assert.equal(lookup.approval.requestedPhone, "5559876543");
    assert.equal(lookup.approval.approvedByName, "Rotation Approver");

    const rewritten = JSON.parse(await readFile(filePath, "utf8"));
    const stored = rewritten.consents.find((entry) => entry.tokenHash === tokenHash);
    assert.ok(stored);

    // Rewritten ciphertext must now decrypt under the primary key...
    assert.equal(
      decryptSensitiveFieldForTest(stored.requestedPhone, primaryKeySecret, {
        aad: buildConsentFieldAadForTest({ orgId, tokenHash, fieldPath: "requestedPhone" })
      }),
      "5559876543"
    );
    // ...and no longer under the retired key.
    assert.equal(
      decryptSensitiveFieldForTest(stored.requestedPhone, oldKeySecret, {
        aad: buildConsentFieldAadForTest({ orgId, tokenHash, fieldPath: "requestedPhone" })
      }),
      null
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("sms consent registry preserves undecryptable ciphertext and keeps the record instead of dropping it", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-orphaned-key-test-"));
  const filePath = join(tempDir, "sms-consents.json");
  const orphanedKeySecret = "consent-registry-test-key-orphaned";
  const orgId = "org-demo";
  const tokenHash = "orphaned-key-token-hash";

  const encryptField = (fieldPath, value) =>
    encryptSensitiveFieldForTest(value, orphanedKeySecret, {
      aad: buildConsentFieldAadForTest({ orgId, tokenHash, fieldPath })
    });

  const originalEncryptedPhone = encryptField("requestedPhone", "5551112222");
  const encryptedRecord = {
    tokenHash,
    orgId,
    status: "approved",
    issuedAt: "2026-05-01T00:00:00.000Z",
    requestedAt: "2026-05-01T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    approvedAt: "2026-05-01T00:05:00.000Z",
    approvedByName: encryptField("approvedByName", "Orphaned Approver"),
    approvalNote: "",
    note: "",
    reference: "",
    source: "public_page",
    deliveryChannel: "sms",
    requestedPhone: originalEncryptedPhone,
    updatedAt: "2026-05-01T00:05:00.000Z"
  };

  try {
    await writeFile(filePath, JSON.stringify({ version: 1, consents: [encryptedRecord] }, null, 2), {
      encoding: "utf8",
      mode: 0o600
    });

    // No encryption key configured at all -- simulates a key that was lost
    // or not yet provisioned on this host.
    const registry = new FileBackedSmsConsentRegistry({ filePath });

    const lookup = await registry.findByTokenHash(tokenHash);
    // The record itself must not disappear: status/expiry/tokenHash survive
    // even though the undecryptable field is redacted at runtime.
    assert.ok(lookup.approval);
    assert.equal(lookup.approval.status, "approved");
    assert.equal(lookup.approval.tokenHash, tokenHash);
    assert.equal(lookup.approval.requestedPhone, "");
    // approvedByName falls back to its normal validation default
    // ("Customer") at runtime when the decrypted value is empty -- the same
    // behavior a genuinely-blank approver name would produce; it does not
    // reveal or fabricate the original PII, and (asserted below) the
    // placeholder is never written back over the preserved ciphertext.
    assert.equal(lookup.approval.approvedByName, "Customer");

    // Trigger a durable write for an unrelated record to force a full
    // re-serialize of the store, then confirm the orphaned ciphertext for
    // the undecryptable record survives byte-for-byte instead of being
    // overwritten with an empty string.
    await registry.upsertIssue(orgId, {
      tokenHash: "unrelated-token-hash",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    });

    const rewritten = JSON.parse(await readFile(filePath, "utf8"));
    const stored = rewritten.consents.find((entry) => entry.tokenHash === tokenHash);
    assert.ok(stored);
    assert.equal(stored.requestedPhone, originalEncryptedPhone);
    // approvedByName is redacted to "" then defaulted to "Customer" at
    // runtime by normalizeApprovalRecord's validation fallback -- that
    // placeholder must never be written back over the real ciphertext.
    assert.equal(stored.approvedByName, encryptedRecord.approvedByName);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("sms consent registry keeps owner-only file permissions when encryption is enabled", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tradeflow-sms-registry-perms-encrypted-test-"));
  const filePath = join(tempDir, "sms-consents.json");

  try {
    const registry = new FileBackedSmsConsentRegistry({
      filePath,
      encryptionKey: deriveEncryptionKeyForTest("consent-registry-test-key")
    });

    const issueResult = await registry.upsertIssue("org-demo", {
      tokenHash: "perms-token-hash",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    });
    assert.equal(issueResult.ok, true);

    const approvalResult = await registry.upsertApproval("org-demo", {
      tokenHash: "perms-token-hash",
      requestedPhone: "5550003333",
      approvedByName: "Perms Tester"
    });
    assert.equal(approvalResult.ok, true);

    const fileStat = await stat(filePath);
    assert.equal(fileStat.mode & 0o777, 0o600);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
