import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { authenticate, createSessionStore } from "../apps/backend/src/auth.js";
import { createAuthSessionRouteSupport } from "../apps/backend/src/routes/auth-session.js";
import { createMembersRouteSupport } from "../apps/backend/src/routes/members.js";
import { FileBackedBillingStore } from "../apps/backend/src/storage/file-backed-billing-store.js";
import { sanitizeString } from "../apps/backend/src/sanitize-string.js";

function createJsonCapture() {
  const calls = [];
  return {
    calls,
    writeJson(response, status, body) {
      calls.push({ response, status, body });
    }
  };
}

test("billing store invites distinct member principals and enforces seat soft gate", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tf-members-"));
  const filePath = join(tempDir, "billing.json");
  try {
    const store = new FileBackedBillingStore({
      filePath,
      now: () => new Date("2026-11-04T12:00:00.000Z")
    });

    await store.upsert("org-crew", {
      billingStatus: "free",
      planId: "free",
      seatLimit: 2,
      orgDisplayName: "Crew Co"
    });
    const ownerCode = await store.issueSignupAccessCode("org-crew");
    assert.equal(ownerCode.ok, true);

    const invite = await store.inviteMember("org-crew", {
      displayName: "Alex",
      createdByUserId: "user-owner"
    });
    assert.equal(invite.ok, true);
    assert.match(invite.accessCode, /^tf_/);
    assert.equal(invite.member.displayName, "Alex");
    assert.equal(invite.member.role, "member");
    assert.equal(invite.seatUsed, 2);

    const ownerPrincipal = await store.findPrincipalByAccessCode(ownerCode.accessCode);
    const memberPrincipal = await store.findPrincipalByAccessCode(invite.accessCode);
    assert.deepEqual(ownerPrincipal, { orgId: "org-crew", userId: "user-owner" });
    assert.equal(memberPrincipal.orgId, "org-crew");
    assert.notEqual(memberPrincipal.userId, "user-owner");

    const over = await store.inviteMember("org-crew", {
      displayName: "Blocked"
    });
    assert.equal(over.ok, false);
    assert.equal(over.status, 402);
    assert.equal(over.code, "seat_limit_reached");

    const joined = await store.recordAccessCodeSignIn(invite.accessCode);
    assert.equal(joined.ok, true);
    assert.equal(joined.member.status, "active");
    assert.equal(joined.member.hasAccessCode, false);
    assert.equal(await store.findPrincipalByAccessCode(invite.accessCode), null);
    const ownerAgain = await store.recordAccessCodeSignIn(ownerCode.accessCode);
    assert.equal(ownerAgain.ok, true);

    const revoked = await store.revokeMember("org-crew", invite.member.memberId);
    assert.equal(revoked.ok, true);
    assert.equal(revoked.member.status, "revoked");
    assert.equal(await store.findPrincipalByAccessCode(invite.accessCode), null);

    const reloaded = new FileBackedBillingStore({ filePath });
    await reloaded.warm();
    assert.equal(reloaded.resolveAccessCodePrincipalSync(invite.accessCode), null);
    assert.deepEqual(reloaded.resolveAccessCodePrincipalSync(ownerCode.accessCode), {
      orgId: "org-crew",
      userId: "user-owner"
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("members routes: owner lists, invites, revokes; sessions drop on revoke", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "tf-members-routes-"));
  const filePath = join(tempDir, "billing.json");
  try {
    const store = new FileBackedBillingStore({ filePath });
    await store.upsert("org-shop", {
      billingStatus: "free",
      planId: "free",
      seatLimit: 5,
      orgDisplayName: "Shop"
    });
    const ownerAccess = await store.issueSignupAccessCode("org-shop");

    const sessionStore = createSessionStore({
      accessTtlMs: 60_000,
      refreshTtlMs: 120_000,
      now: () => Date.now()
    });
    const tokenMap = new Map();

    function createAuthRoutes({ readJsonBody, writeJson }) {
      return createAuthSessionRouteSupport({
        readJsonBody,
        writeJson,
        sanitizeString,
        sessionStore,
        tokenMap,
        resolveDynamicAccessCode: (code) => store.findPrincipalByAccessCode(code),
        onAccessCodeSignedIn: (code) => store.recordAccessCodeSignIn(code)
      });
    }

    function createMemberRoutes({ readJsonBody, writeJson }) {
      return createMembersRouteSupport({
        authenticate: (request) => authenticate(request, tokenMap, sessionStore, {
          resolveDynamicPrincipal: (code) => store.resolveAccessCodePrincipalSync(code)
        }),
        resolveRequestOrg: (_request, orgId) => ({ ok: true, orgId }),
        readJsonBody,
        writeJson,
        billingStore: store,
        sessionStore,
        tokenMap,
        resolveRequestOrigin: () => "https://api.example.test"
      });
    }

    const signInCapture = createJsonCapture();
    await createAuthRoutes({
      readJsonBody: async () => ({ accessCode: ownerAccess.accessCode }),
      writeJson: signInCapture.writeJson
    }).handleAuthSessionRequest(
      { method: "POST", headers: {} },
      {},
      { action: "sign-in" }
    );
    assert.equal(signInCapture.calls[0].status, 200);
    const ownerSession = signInCapture.calls[0].body.session;

    const listCapture = createJsonCapture();
    await createMemberRoutes({
      readJsonBody: async () => ({}),
      writeJson: listCapture.writeJson
    }).handleMembersRequest(
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${ownerSession.accessToken}`,
          "x-tradeflow-org": "org-shop"
        }
      },
      {},
      { action: "collection" }
    );
    assert.equal(listCapture.calls[0].status, 200);
    assert.equal(listCapture.calls[0].body.canManage, true);
    assert.ok(listCapture.calls[0].body.members.some((m) => m.role === "owner"));

    const inviteCapture = createJsonCapture();
    await createMemberRoutes({
      readJsonBody: async () => ({ displayName: "Jordan" }),
      writeJson: inviteCapture.writeJson
    }).handleMembersRequest(
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerSession.accessToken}`,
          "x-tradeflow-org": "org-shop"
        }
      },
      {},
      { action: "collection" }
    );
    assert.equal(inviteCapture.calls[0].status, 200);
    assert.match(inviteCapture.calls[0].body.accessCode, /^tf_/);
    assert.equal(inviteCapture.calls[0].body.inviteLink, "https://api.example.test/join");
    assert.equal(inviteCapture.calls[0].body.inviteLink.includes("accessCode="), false);
    const memberCode = inviteCapture.calls[0].body.accessCode;
    const invitedMember = inviteCapture.calls[0].body.member;

    const memberSignInCapture = createJsonCapture();
    await createAuthRoutes({
      readJsonBody: async () => ({ accessCode: memberCode }),
      writeJson: memberSignInCapture.writeJson
    }).handleAuthSessionRequest(
      { method: "POST", headers: {} },
      {},
      { action: "sign-in" }
    );
    const memberSession = memberSignInCapture.calls[0].body.session;
    assert.equal(memberSession.userId, invitedMember.userId);

    const revokeCapture = createJsonCapture();
    await createMemberRoutes({
      readJsonBody: async () => ({}),
      writeJson: revokeCapture.writeJson
    }).handleMembersRequest(
      {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${ownerSession.accessToken}`,
          "x-tradeflow-org": "org-shop"
        }
      },
      {},
      { action: "item", memberId: invitedMember.memberId }
    );
    assert.equal(revokeCapture.calls[0].status, 200);
    assert.equal(revokeCapture.calls[0].body.member.status, "revoked");

    const resolved = sessionStore.resolveAccessToken(memberSession.accessToken);
    assert.equal(resolved.ok, false);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
