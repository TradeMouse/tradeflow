import {
  memberCanManageTeam,
  toPublicMember
} from "../storage/file-backed-billing-store.js";
import { sanitizeString } from "../sanitize-string.js";

/**
 * Self-serve org member invite / list / revoke.
 * Reuses billing-store access codes + session sign-in (same model as /onboard).
 */
export function createMembersRouteSupport({
  authenticate,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  billingStore,
  sessionStore,
  tokenMap,
  resolveRequestOrigin,
  publicAppBaseUrl = "",
  sanitizeString: sanitize = sanitizeString
} = {}) {
  function buildJoinLink(request) {
    const configured = sanitize(publicAppBaseUrl, 2_000);
    const origin = configured
      || (typeof resolveRequestOrigin === "function" ? resolveRequestOrigin(request) : "");
    const base = String(origin || "http://localhost").replace(/\/$/, "");
    return `${base}/join`;
  }
  function parseMembersRoute(pathname) {
    if (pathname === "/api/members") {
      return { action: "collection" };
    }

    const match = pathname.match(/^\/api\/members\/([^/]+)$/);
    if (match) {
      return {
        action: "item",
        memberId: decodeURIComponent(match[1] || "")
      };
    }

    return null;
  }

  async function handleMembersRequest(request, response, route = {}) {
    if (route.action === "collection") {
      if (request.method === "GET") {
        await handleListMembers(request, response);
        return;
      }
      if (request.method === "POST") {
        await handleInviteMember(request, response);
        return;
      }
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    if (route.action === "item") {
      if (request.method === "DELETE") {
        await handleRevokeMember(request, response, route.memberId);
        return;
      }
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    writeJson(response, 404, { error: "Not found" });
  }

  async function authenticateOrgMember(request) {
    const auth = authenticate(request, tokenMap, sessionStore);
    if (!auth.ok) {
      return { ok: false, status: auth.status, error: auth.error };
    }

    const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
    if (!orgResolution.ok) {
      return { ok: false, status: 403, error: orgResolution.error };
    }

    await billingStore.warm?.();
    let actor = billingStore.findMemberForPrincipal?.(orgResolution.orgId, auth.principal.userId) || null;

    // Legacy sessions / static tokens: treat signup owner principal as owner even
    // before the members array has been hydrated on disk.
    if (!actor) {
      const existing = await billingStore.getByOrgId(orgResolution.orgId);
      const signupUserId = existing.billing?.signupUserId || "user-owner";
      if (auth.principal.userId === signupUserId || auth.principal.userId === "user-owner") {
        actor = {
          memberId: `mem_owner_${orgResolution.orgId}`.slice(0, 128),
          userId: auth.principal.userId,
          displayName: existing.billing?.orgDisplayName || "Owner",
          role: "owner",
          status: "active"
        };
      }
    }

    if (!actor || actor.status === "revoked") {
      return {
        ok: false,
        status: 403,
        error: "Member access revoked or unknown for this workspace"
      };
    }

    return {
      ok: true,
      orgId: orgResolution.orgId,
      principal: auth.principal,
      actor
    };
  }

  async function handleListMembers(request, response) {
    const auth = await authenticateOrgMember(request);
    if (!auth.ok) {
      writeJson(response, auth.status, { error: auth.error });
      return;
    }

    const listed = await billingStore.listMembers(auth.orgId);
    if (!listed.ok) {
      writeJson(response, listed.status || 503, {
        error: listed.error || "Unable to list members"
      });
      return;
    }

    writeJson(response, 200, {
      members: listed.members,
      seatLimit: listed.seatLimit,
      seatUsed: listed.seatUsed,
      canManage: memberCanManageTeam(auth.actor),
      actor: toPublicMember(auth.actor),
      persistence: listed.persistence
    });
  }

  async function handleInviteMember(request, response) {
    const auth = await authenticateOrgMember(request);
    if (!auth.ok) {
      writeJson(response, auth.status, { error: auth.error });
      return;
    }

    if (!memberCanManageTeam(auth.actor)) {
      writeJson(response, 403, {
        error: "Only workspace owners can invite members",
        code: "owner_required"
      });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const displayName = sanitize(payload?.displayName || payload?.name, 128) || "";
    const invited = await billingStore.inviteMember(auth.orgId, {
      displayName,
      createdByUserId: auth.principal.userId,
      role: "member"
    });

    if (!invited.ok) {
      writeJson(response, invited.status || 503, {
        error: invited.error || "Unable to invite member",
        code: invited.code,
        seatLimit: invited.seatLimit,
        seatUsed: invited.seatUsed
      });
      return;
    }

    const inviteLink = buildJoinLink(request);

    writeJson(response, 200, {
      member: invited.member,
      accessCode: invited.accessCode,
      inviteLink,
      members: invited.members,
      seatLimit: invited.seatLimit,
      seatUsed: invited.seatUsed,
      note: "Share the access code once, separately from the join link. Teammate codes work a single time and expire in 7 days. Paste the code in the app under Join Workspace.",
      persistence: invited.persistence
    });
  }

  async function handleRevokeMember(request, response, memberId) {
    const auth = await authenticateOrgMember(request);
    if (!auth.ok) {
      writeJson(response, auth.status, { error: auth.error });
      return;
    }

    if (!memberCanManageTeam(auth.actor)) {
      writeJson(response, 403, {
        error: "Only workspace owners can remove members",
        code: "owner_required"
      });
      return;
    }

    const revoked = await billingStore.revokeMember(auth.orgId, memberId, {
      actorUserId: auth.principal.userId
    });
    if (!revoked.ok) {
      writeJson(response, revoked.status || 503, {
        error: revoked.error || "Unable to remove member",
        code: revoked.code
      });
      return;
    }

    if (revoked.revokedPrincipal && typeof sessionStore?.revokePrincipal === "function") {
      sessionStore.revokePrincipal(
        revoked.revokedPrincipal.orgId,
        revoked.revokedPrincipal.userId
      );
    }

    writeJson(response, 200, {
      member: revoked.member,
      members: revoked.members,
      seatLimit: revoked.seatLimit,
      seatUsed: revoked.seatUsed,
      persistence: revoked.persistence
    });
  }

  return {
    parseMembersRoute,
    handleMembersRequest
  };
}
