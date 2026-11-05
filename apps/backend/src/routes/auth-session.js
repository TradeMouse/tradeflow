import { resolveRequestedOrg } from "../auth.js";

export function createAuthSessionRouteSupport({
  readJsonBody,
  writeJson,
  sanitizeString,
  sessionStore,
  tokenMap,
  resolveDynamicAccessCode = null,
  onAccessCodeSignedIn = null
} = {}) {
  function parseAuthSessionRoute(pathname) {
    if (pathname === "/api/auth/sign-in" || pathname === "/api/auth/session/sign-in") {
      return { action: "sign-in" };
    }

    if (pathname === "/api/auth/refresh" || pathname === "/api/auth/session/refresh") {
      return { action: "refresh" };
    }

    return null;
  }

  async function handleAuthSessionRequest(request, response, { action } = {}) {
    if (action === "sign-in") {
      await handleAuthSessionSignInRequest(request, response);
      return;
    }

    if (action === "refresh") {
      await handleAuthSessionRefreshRequest(request, response);
    }
  }

  async function handleAuthSessionSignInRequest(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const accessCode = sanitizeString(payload?.accessCode, 256);
    if (!accessCode) {
      writeJson(response, 422, { error: "Sign-in requires accessCode" });
      return;
    }

    let principal = tokenMap.get(accessCode) || null;
    if (!principal && typeof resolveDynamicAccessCode === "function") {
      principal = await resolveDynamicAccessCode(accessCode);
    }
    if (!principal) {
      writeJson(response, 401, { error: "Invalid access code" });
      return;
    }

    const orgResolution = resolveRequestedOrg(request, payload?.orgId, principal.orgId);
    if (!orgResolution.ok) {
      writeJson(response, 403, { error: orgResolution.error });
      return;
    }

    const session = sessionStore.createSession({
      orgId: orgResolution.orgId,
      userId: principal.userId
    });

    if (typeof onAccessCodeSignedIn === "function") {
      try {
        await onAccessCodeSignedIn(accessCode, {
          orgId: orgResolution.orgId,
          userId: principal.userId
        });
      } catch {
        // Non-fatal: session is still valid even if join bookkeeping fails.
      }
    }

    writeJson(response, 200, {
      session
    });
  }

  async function handleAuthSessionRefreshRequest(request, response) {
    if (request.method !== "POST") {
      writeJson(response, 405, { error: "Method not allowed" });
      return;
    }

    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const refreshToken = sanitizeString(payload?.refreshToken, 256);
    if (!refreshToken) {
      writeJson(response, 422, { error: "Refresh requires refreshToken" });
      return;
    }

    const requestedOrgResolution = resolveRequestedOrg(request, payload?.orgId, "");
    if (!requestedOrgResolution.ok) {
      writeJson(response, 403, { error: requestedOrgResolution.error });
      return;
    }

    const refreshResult = sessionStore.refreshSession(refreshToken, {
      expectedOrgId: requestedOrgResolution.orgId
    });
    if (!refreshResult.ok) {
      if (refreshResult.reason === "expired") {
        writeJson(response, 401, { error: "Refresh token expired" });
        return;
      }

      if (refreshResult.reason === "org_mismatch") {
        writeJson(response, 403, { error: "Cross-org access denied" });
        return;
      }

      writeJson(response, 401, { error: "Invalid refresh token" });
      return;
    }

    writeJson(response, 200, {
      session: refreshResult.session
    });
  }

  return {
    parseAuthSessionRoute,
    handleAuthSessionRequest
  };
}
