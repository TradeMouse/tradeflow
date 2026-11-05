import { randomBytes } from "node:crypto";
import { sanitizeString } from "./sanitize-string.js";

export function resolveAuthTokenMap(raw, { allowInsecureDefaults = false } = {}) {
  const defaults = new Map([
    ["dev-local-token", { orgId: "org-demo", userId: "user-dev" }],
    ["dev-other-token", { orgId: "org-other", userId: "user-other" }]
  ]);
  const fallback = () => (allowInsecureDefaults ? defaults : new Map());

  if (typeof raw !== "string" || !raw.trim()) {
    return fallback();
  }

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return fallback();
    }

    const resolved = new Map();
    for (const [token, principalInput] of Object.entries(parsed)) {
      const normalizedToken = sanitizeString(token, 256);
      if (!normalizedToken) {
        continue;
      }

      const principal = normalizePrincipal(principalInput);
      if (!principal) {
        continue;
      }

      resolved.set(normalizedToken, principal);
    }

    if (resolved.size > 0) {
      return resolved;
    }

    return fallback();
  } catch {
    return fallback();
  }
}

export function shouldAllowInsecureDevAuthDefaults({ requested = false, localContext = false, nodeEnv } = {}) {
  if (!requested || !localContext) {
    return false;
  }

  if (isProductionNodeEnv(nodeEnv)) {
    return false;
  }

  return isLocalDevelopmentNodeEnv(nodeEnv);
}

export function authenticate(request, tokenMap, authSessionStore, options = {}) {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return {
      ok: false,
      status: 401,
      error: "Missing bearer token"
    };
  }

  const token = authorization.slice("Bearer ".length).trim();
  const principal = tokenMap.get(token);
  if (principal) {
    return {
      ok: true,
      principal
    };
  }

  const sessionAuth = authSessionStore.resolveAccessToken(token);
  if (sessionAuth.ok) {
    return {
      ok: true,
      principal: sessionAuth.principal
    };
  }

  if (sessionAuth.reason === "expired") {
    return {
      ok: false,
      status: 401,
      error: "Session token expired"
    };
  }

  if (sessionAuth.reason === "invalid" && looksLikeSessionAccessToken(token)) {
    return {
      ok: false,
      status: 401,
      error: "Invalid session token"
    };
  }

  // Self-serve signup access codes (hashed in the billing store). Optional sync resolver.
  const resolveDynamicPrincipal = typeof options?.resolveDynamicPrincipal === "function"
    ? options.resolveDynamicPrincipal
    : typeof authSessionStore?.resolveDynamicPrincipal === "function"
      ? authSessionStore.resolveDynamicPrincipal.bind(authSessionStore)
      : null;
  if (resolveDynamicPrincipal) {
    const dynamicPrincipal = resolveDynamicPrincipal(token);
    if (dynamicPrincipal?.orgId && dynamicPrincipal?.userId) {
      return {
        ok: true,
        principal: {
          orgId: dynamicPrincipal.orgId,
          userId: dynamicPrincipal.userId
        }
      };
    }
  }

  return {
    ok: false,
    status: 401,
    error: "Invalid bearer token"
  };
}

export function resolveRequestedOrg(request, payloadOrgId, tokenOrgId) {
  const requestOrgId = sanitizeOrgId(request.headers["x-tradeflow-org"]);
  const bodyOrgId = sanitizeOrgId(payloadOrgId);
  if (requestOrgId && bodyOrgId && requestOrgId !== bodyOrgId) {
    return {
      ok: false,
      error: "Cross-org access denied"
    };
  }

  const requestedOrgId = bodyOrgId || requestOrgId || "";
  if (tokenOrgId && requestedOrgId && tokenOrgId !== requestedOrgId) {
    return {
      ok: false,
      error: "Cross-org access denied"
    };
  }

  return {
    ok: true,
    orgId: tokenOrgId || requestedOrgId
  };
}

export function resolveRequestOrg(request, tokenOrgId) {
  const requestOrgId = sanitizeOrgId(request.headers["x-tradeflow-org"]);

  if (requestOrgId && requestOrgId !== tokenOrgId) {
    return {
      ok: false,
      error: "Cross-org access denied"
    };
  }

  return {
    ok: true,
    orgId: requestOrgId || tokenOrgId
  };
}

export function createSessionStore({ accessTtlMs, refreshTtlMs, now = () => Date.now() }) {
  const accessSessions = new Map();
  const refreshSessions = new Map();
  const principalSessions = new Map();
  const resolvedNow = typeof now === "function" ? now : () => Date.now();

  function purgeExpiredSessions(currentTime = resolvedNow()) {
    for (const [token, session] of accessSessions.entries()) {
      if (session.accessExpiresAtMs <= currentTime) {
        accessSessions.delete(token);
      }
    }

    for (const [token, session] of refreshSessions.entries()) {
      if (session.refreshExpiresAtMs <= currentTime) {
        deleteSession(session);
      }
    }
  }

  function createSessionToken(prefix) {
    return `${prefix}${randomBytes(24).toString("hex")}`;
  }

  function formatSession(session) {
    return {
      tokenType: "Bearer",
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      orgId: session.principal.orgId,
      userId: session.principal.userId,
      expiresAt: new Date(session.accessExpiresAtMs).toISOString(),
      refreshExpiresAt: new Date(session.refreshExpiresAtMs).toISOString()
    };
  }

  function getPrincipalSessionKey(principal) {
    return JSON.stringify([principal.orgId, principal.userId]);
  }

  function deleteSession(session) {
    accessSessions.delete(session.accessToken);
    refreshSessions.delete(session.refreshToken);
    principalSessions.delete(getPrincipalSessionKey(session.principal));
  }

  function upsertSession(principal, currentTime = resolvedNow()) {
    const principalKey = getPrincipalSessionKey(principal);
    const existingSession = principalSessions.get(principalKey);
    if (existingSession && existingSession.refreshExpiresAtMs > currentTime) {
      if (existingSession.accessExpiresAtMs > currentTime) {
        return existingSession;
      }

      // The refresh session is still valid but the access token has expired.
      // Rotate the access token in place instead of handing back a token that
      // is already dead on arrival (previously caused a client that re-signs-in
      // instead of refreshing to be locked out until the refresh token itself
      // expired).
      accessSessions.delete(existingSession.accessToken);
      existingSession.accessToken = createSessionToken("sess_");
      existingSession.accessExpiresAtMs = currentTime + accessTtlMs;
      accessSessions.set(existingSession.accessToken, existingSession);
      return existingSession;
    }

    if (existingSession) {
      deleteSession(existingSession);
    }

    const session = {
      principal: {
        orgId: principal.orgId,
        userId: principal.userId
      },
      accessToken: createSessionToken("sess_"),
      refreshToken: createSessionToken("sref_"),
      accessExpiresAtMs: currentTime + accessTtlMs,
      refreshExpiresAtMs: currentTime + refreshTtlMs
    };
    accessSessions.set(session.accessToken, session);
    refreshSessions.set(session.refreshToken, session);
    principalSessions.set(principalKey, session);
    return session;
  }

  return {
    createSession(principal) {
      purgeExpiredSessions();
      const session = upsertSession(principal);
      return formatSession(session);
    },
    resolveAccessToken(token) {
      purgeExpiredSessions();
      const session = accessSessions.get(token);
      if (!session) {
        return {
          ok: false,
          reason: "invalid"
        };
      }

      if (session.accessExpiresAtMs <= resolvedNow()) {
        deleteSession(session);
        return {
          ok: false,
          reason: "expired"
        };
      }

      return {
        ok: true,
        principal: session.principal
      };
    },
    refreshSession(refreshToken, { expectedOrgId = "" } = {}) {
      purgeExpiredSessions();
      const session = refreshSessions.get(refreshToken);
      if (!session) {
        return {
          ok: false,
          reason: "invalid"
        };
      }

      if (session.refreshExpiresAtMs <= resolvedNow()) {
        deleteSession(session);
        return {
          ok: false,
          reason: "expired"
        };
      }

      if (expectedOrgId && expectedOrgId !== session.principal.orgId) {
        return {
          ok: false,
          reason: "org_mismatch"
        };
      }

      deleteSession(session);
      const nextSession = upsertSession(session.principal);
      return {
        ok: true,
        session: formatSession(nextSession)
      };
    },
    revokePrincipal(orgId, userId) {
      purgeExpiredSessions();
      const principal = normalizePrincipal({ orgId, userId });
      if (!principal) {
        return { ok: false, reason: "invalid" };
      }

      const principalKey = getPrincipalSessionKey(principal);
      const session = principalSessions.get(principalKey);
      if (!session) {
        return { ok: true, revoked: false };
      }

      deleteSession(session);
      return { ok: true, revoked: true };
    }
  };
}

function isProductionNodeEnv(nodeEnv) {
  return sanitizeString(nodeEnv, 64)?.toLowerCase() === "production";
}

function isLocalDevelopmentNodeEnv(nodeEnv) {
  const normalized = sanitizeString(nodeEnv, 64)?.toLowerCase();
  return normalized === "development" || normalized === "test";
}

function normalizePrincipal(input) {
  if (typeof input === "string") {
    const orgId = sanitizeOrgId(input);
    if (!orgId) {
      return null;
    }

    return {
      orgId,
      userId: "configured-user"
    };
  }

  if (!input || typeof input !== "object") {
    return null;
  }

  const orgId = sanitizeOrgId(input.orgId);
  const userId = sanitizeString(input.userId, 256) || "configured-user";
  if (!orgId) {
    return null;
  }

  return {
    orgId,
    userId
  };
}

function looksLikeSessionAccessToken(token) {
  return typeof token === "string" && token.startsWith("sess_");
}

function sanitizeOrgId(value) {
  return sanitizeString(value, 128);
}
