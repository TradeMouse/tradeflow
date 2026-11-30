import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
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

export function createSessionStore({
  accessTtlMs,
  refreshTtlMs,
  now = () => Date.now(),
  filePath = ""
} = {}) {
  const accessSessions = new Map();
  const refreshSessions = new Map();
  const principalSessions = new Map();
  const resolvedNow = typeof now === "function" ? now : () => Date.now();
  const sessionFilePath = typeof filePath === "string" ? filePath.trim() : "";
  let persistQueue = Promise.resolve();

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

  function exportSessions() {
    const exported = [];
    const seen = new Set();
    for (const session of refreshSessions.values()) {
      if (seen.has(session.refreshToken)) {
        continue;
      }
      seen.add(session.refreshToken);
      if (session.refreshExpiresAtMs <= resolvedNow()) {
        continue;
      }
      exported.push({
        orgId: session.principal.orgId,
        userId: session.principal.userId,
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        accessExpiresAtMs: session.accessExpiresAtMs,
        refreshExpiresAtMs: session.refreshExpiresAtMs
      });
    }
    return exported;
  }

  function rememberSession(session) {
    if (!session?.accessToken || !session?.refreshToken || !session?.principal?.orgId) {
      return;
    }
    accessSessions.set(session.accessToken, session);
    refreshSessions.set(session.refreshToken, session);
    principalSessions.set(getPrincipalSessionKey(session.principal), session);
  }

  function persist() {
    if (!sessionFilePath) {
      return Promise.resolve();
    }
    const body = JSON.stringify({
      version: 1,
      sessions: exportSessions()
    }, null, 2);
    persistQueue = persistQueue.then(() => writeSessionFile(sessionFilePath, body), () => writeSessionFile(sessionFilePath, body));
    return persistQueue;
  }

  async function hydrate() {
    if (!sessionFilePath) {
      return { loaded: false, count: 0 };
    }
    try {
      const raw = await readFile(sessionFilePath, "utf8");
      const parsed = JSON.parse(raw);
      const entries = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      accessSessions.clear();
      refreshSessions.clear();
      principalSessions.clear();
      for (const entry of entries) {
        const principal = normalizePrincipal({
          orgId: entry?.orgId,
          userId: entry?.userId
        });
        const accessToken = typeof entry?.accessToken === "string" ? entry.accessToken : "";
        const refreshToken = typeof entry?.refreshToken === "string" ? entry.refreshToken : "";
        const accessExpiresAtMs = Number(entry?.accessExpiresAtMs);
        const refreshExpiresAtMs = Number(entry?.refreshExpiresAtMs);
        if (!principal || !accessToken || !refreshToken) {
          continue;
        }
        if (!Number.isFinite(refreshExpiresAtMs) || refreshExpiresAtMs <= resolvedNow()) {
          continue;
        }
        rememberSession({
          principal,
          accessToken,
          refreshToken,
          accessExpiresAtMs: Number.isFinite(accessExpiresAtMs) ? accessExpiresAtMs : refreshExpiresAtMs,
          refreshExpiresAtMs
        });
      }
      return { loaded: true, count: refreshSessions.size };
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return { loaded: true, count: 0 };
      }
      return { loaded: false, count: 0, error: "session_file_unreadable" };
    }
  }

  return {
    hydrate,
    flush: () => persist(),
    createSession(principal) {
      purgeExpiredSessions();
      const session = upsertSession(principal);
      void persist().catch(() => {});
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
      void persist().catch(() => {});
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
      void persist().catch(() => {});
      return { ok: true, revoked: true };
    }
  };
}

async function writeSessionFile(filePath, body) {
  const directory = dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await mkdir(directory, { recursive: true });
  await writeFile(tempPath, body, { encoding: "utf8", mode: 0o600 });
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    try {
      await unlink(tempPath);
    } catch {
      // The original write error is the one that matters.
    }
    throw error;
  }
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
