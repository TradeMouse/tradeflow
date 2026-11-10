import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { sanitizeString } from "../sanitize-string.js";
import { canonicalizePlanId, resolvePlanCatalogEntry } from "../billing/plans.js";
import {
  voiceEstimateLimitDeniedPayload,
  voiceEstimateUsageSnapshot
} from "../billing/voice-estimates.js";

const INVITE_ACCESS_CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OPEN_SIGNUP_STATUSES = new Set(["pending", "confirming", "awaiting_payment"]);

export function isAbandonedIncompleteSignup(billing) {
  if (!billing || billing.billingStatus !== "incomplete") {
    return false;
  }
  if (billing.accessCodeHash || billing.stripeSubscriptionId) {
    return false;
  }
  return true;
}

const DEFAULT_PERSISTENCE = Object.freeze({
  attempted: false,
  persisted: true,
  reason: "initial_state"
});

/**
 * File-backed org billing records. Keyed by orgId.
 * Access-code hashes for self-serve signup live on the same record so sign-in
 * can resolve a principal without expanding TRADEFLOW_AUTH_TOKENS.
 */
export class FileBackedBillingStore {
  #filePath;
  #writeQueue = Promise.resolve();
  #records = new Map();
  #accessCodeIndex = new Map();
  /** @type {Map<string, { orgId: string, userId: string }>} hash → principal for sync auth */
  #accessCodePrincipals = new Map();
  #loaded = false;
  #loadPromise = null;
  #lastPersistence = createPersistenceStatus(DEFAULT_PERSISTENCE);
  #now;

  /** @type {Map<string, object>} pendingId → pending free-pilot signup */
  #pendingSignups = new Map();
  /** @type {Set<string>} in-process single-flight locks for confirm */
  #confirmLocks = new Set();

  constructor({ filePath, now = () => new Date() } = {}) {
    this.#filePath = filePath;
    this.#now = now;
  }

  async getByOrgId(orgId) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    const entry = this.#records.get(key);
    return {
      billing: entry ? clone(entry) : null,
      persistence: clone(this.#lastPersistence)
    };
  }

  /**
   * Returns existing record or creates a comped Free default.
   * Existing orgs without a row stay on Free until they subscribe to Pro.
   */
  async getOrCreate(orgId, { defaults } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: clone(this.#lastPersistence)
      };
    }

    const existing = this.#records.get(key);
    if (existing) {
      return {
        ok: true,
        status: 200,
        created: false,
        billing: clone(existing),
        persistence: clone(this.#lastPersistence)
      };
    }

    const created = normalizeBillingRecord(key, {
      billingStatus: "free",
      planId: "free",
      ...defaults
    }, { now: this.#now });

    this.#records.set(key, created);
    this.#reindexAccessCodes();
    const persistence = await this.#persist();

    return {
      ok: true,
      status: 200,
      created: true,
      billing: clone(created),
      persistence
    };
  }

  async upsert(orgId, patch = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required",
        persistence: clone(this.#lastPersistence)
      };
    }

    const current = this.#records.get(key) || null;
    const next = normalizeBillingRecord(key, {
      ...(current || {}),
      ...patch,
      orgId: key
    }, { now: this.#now });

    if (!next) {
      return {
        ok: false,
        status: 422,
        error: "Invalid billing record",
        persistence: clone(this.#lastPersistence)
      };
    }

    this.#records.set(key, next);
    this.#reindexAccessCodes();
    const persistence = await this.#persist();

    return {
      ok: true,
      status: 200,
      billing: clone(next),
      persistence
    };
  }

  async findByPendingCheckoutSessionId(checkoutSessionId) {
    await this.#ensureLoaded();
    const needle = sanitizeString(checkoutSessionId, 256) || "";
    if (!needle) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }
    for (const record of this.#records.values()) {
      if (record.pendingCheckoutSessionId === needle) {
        return { billing: clone(record), persistence: clone(this.#lastPersistence) };
      }
    }
    return { billing: null, persistence: clone(this.#lastPersistence) };
  }

  async findByStripeCustomerId(customerId) {
    await this.#ensureLoaded();
    const needle = sanitizeString(customerId, 256) || "";
    if (!needle) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    for (const record of this.#records.values()) {
      if (record.stripeCustomerId === needle) {
        return { billing: clone(record), persistence: clone(this.#lastPersistence) };
      }
    }

    return { billing: null, persistence: clone(this.#lastPersistence) };
  }

  async findByStripeSubscriptionId(subscriptionId) {
    await this.#ensureLoaded();
    const needle = sanitizeString(subscriptionId, 256) || "";
    if (!needle) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    for (const record of this.#records.values()) {
      if (record.stripeSubscriptionId === needle) {
        return { billing: clone(record), persistence: clone(this.#lastPersistence) };
      }
    }

    return { billing: null, persistence: clone(this.#lastPersistence) };
  }

  async findPrincipalByAccessCode(accessCode) {
    await this.#ensureLoaded();
    return this.resolveAccessCodePrincipalSync(accessCode);
  }

  /**
   * Sync principal lookup for Bearer auth after the store has been loaded.
   * Returns null until the first ensureLoaded/getOrCreate has run.
   */
  resolveAccessCodePrincipalSync(accessCode) {
    const code = sanitizeString(accessCode, 256) || "";
    if (!code) {
      return null;
    }

    const hash = hashAccessCode(code);
    const cached = this.#accessCodePrincipals.get(hash);
    if (cached) {
      return { ...cached };
    }

    const orgId = this.#accessCodeIndex.get(hash);
    if (!orgId) {
      return null;
    }

    const record = this.#records.get(orgId);
    if (!record) {
      return null;
    }

    return {
      orgId: record.orgId,
      userId: record.signupUserId || "user-owner"
    };
  }

  async issueSignupAccessCode(orgId, { userId = "user-owner" } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const ownerUserId = sanitizeString(userId, 128) || "user-owner";
    const accessCode = `tf_${randomBytes(18).toString("base64url")}`;
    const accessCodeHash = hashAccessCode(accessCode);
    const current = this.#records.get(key);
    const members = ensureOwnerMemberList(current?.members, {
      orgId: key,
      signupUserId: ownerUserId,
      accessCodeHash,
      orgDisplayName: current?.orgDisplayName || "",
      now: this.#now
    }).map((member) => {
      if (member.role === "owner" || member.userId === ownerUserId) {
        return {
          ...member,
          userId: ownerUserId,
          role: "owner",
          status: member.status === "revoked" ? "active" : (member.status || "active"),
          accessCodeHash,
          accessCodePolicy: "rotatable",
          accessCodeExpiresAt: "",
          revokedAt: ""
        };
      }
      return member;
    });

    const result = await this.upsert(key, {
      accessCodeHash,
      signupUserId: ownerUserId,
      members
    });

    if (!result.ok) {
      return result;
    }

    return {
      ok: true,
      status: 200,
      accessCode,
      billing: result.billing,
      persistence: result.persistence
    };
  }

  async listMembers(orgId) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const members = ensureOwnerMemberList(ensured.billing.members, {
      orgId: key,
      signupUserId: ensured.billing.signupUserId || "user-owner",
      accessCodeHash: ensured.billing.accessCodeHash || "",
      orgDisplayName: ensured.billing.orgDisplayName || "",
      now: this.#now
    });

    if (!Array.isArray(ensured.billing.members) || ensured.billing.members.length === 0) {
      const synced = await this.upsert(key, { members });
      if (!synced.ok) {
        return synced;
      }
      return {
        ok: true,
        status: 200,
        members: members.map(toPublicMember),
        seatLimit: Number(synced.billing.seatLimit) || 0,
        seatUsed: countOccupiedSeats(members),
        billing: synced.billing,
        persistence: synced.persistence
      };
    }

    return {
      ok: true,
      status: 200,
      members: members.map(toPublicMember),
      seatLimit: Number(ensured.billing.seatLimit) || 0,
      seatUsed: countOccupiedSeats(members),
      billing: ensured.billing,
      persistence: ensured.persistence
    };
  }

  async inviteMember(orgId, {
    displayName = "",
    createdByUserId = "",
    role = "member"
  } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const members = ensureOwnerMemberList(ensured.billing.members, {
      orgId: key,
      signupUserId: ensured.billing.signupUserId || "user-owner",
      accessCodeHash: ensured.billing.accessCodeHash || "",
      orgDisplayName: ensured.billing.orgDisplayName || "",
      now: this.#now
    });

    const seatLimit = Number(ensured.billing.seatLimit) || 0;
    const seatUsed = countOccupiedSeats(members);
    if (seatLimit > 0 && seatUsed >= seatLimit) {
      return {
        ok: false,
        status: 402,
        error: "Seat limit reached for this plan",
        code: "seat_limit_reached",
        seatLimit,
        seatUsed
      };
    }

    const inviteRole = sanitizeString(role, 32)?.toLowerCase() === "owner" ? "owner" : "member";
    const memberId = `mem_${randomBytes(9).toString("hex")}`;
    const userId = `user-${memberId}`;
    const accessCode = `tf_${randomBytes(18).toString("base64url")}`;
    const timestamp = toIso(this.#now());
    const member = normalizeMemberRecord({
      memberId,
      userId,
      displayName: sanitizeString(displayName, 128) || "Teammate",
      role: inviteRole,
      status: "invited",
      accessCodeHash: hashAccessCode(accessCode),
      accessCodePolicy: "single_use",
      accessCodeExpiresAt: toIso(new Date(this.#now().getTime() + INVITE_ACCESS_CODE_TTL_MS)),
      invitedAt: timestamp,
      joinedAt: "",
      revokedAt: "",
      createdByUserId: sanitizeString(createdByUserId, 128) || ""
    }, { now: this.#now });

    const nextMembers = [...members, member];
    const result = await this.upsert(key, { members: nextMembers });
    if (!result.ok) {
      return result;
    }

    return {
      ok: true,
      status: 200,
      accessCode,
      member: toPublicMember(member),
      members: nextMembers.map(toPublicMember),
      seatLimit,
      seatUsed: countOccupiedSeats(nextMembers),
      billing: result.billing,
      persistence: result.persistence
    };
  }

  async revokeMember(orgId, memberId, { actorUserId = "" } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    const targetId = sanitizeString(memberId, 128) || "";
    if (!key || !targetId) {
      return { ok: false, status: 422, error: "Org id and member id are required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const members = ensureOwnerMemberList(ensured.billing.members, {
      orgId: key,
      signupUserId: ensured.billing.signupUserId || "user-owner",
      accessCodeHash: ensured.billing.accessCodeHash || "",
      orgDisplayName: ensured.billing.orgDisplayName || "",
      now: this.#now
    });

    const index = members.findIndex((member) => member.memberId === targetId || member.userId === targetId);
    if (index < 0) {
      return { ok: false, status: 404, error: "Member not found" };
    }

    const target = members[index];
    if (target.status === "revoked") {
      return {
        ok: true,
        status: 200,
        alreadyRevoked: true,
        member: toPublicMember(target),
        members: members.map(toPublicMember),
        seatLimit: Number(ensured.billing.seatLimit) || 0,
        seatUsed: countOccupiedSeats(members),
        billing: ensured.billing,
        persistence: ensured.persistence
      };
    }

    const activeOwners = members.filter((member) => member.role === "owner" && member.status !== "revoked");
    if (target.role === "owner" && activeOwners.length <= 1) {
      return {
        ok: false,
        status: 422,
        error: "Cannot remove the last owner from this workspace",
        code: "last_owner"
      };
    }

    const actor = sanitizeString(actorUserId, 128) || "";
    if (actor && target.userId === actor && target.role === "owner" && activeOwners.length <= 1) {
      return {
        ok: false,
        status: 422,
        error: "Cannot remove the last owner from this workspace",
        code: "last_owner"
      };
    }

    const timestamp = toIso(this.#now());
    const revoked = {
      ...target,
      status: "revoked",
      accessCodeHash: "",
      revokedAt: timestamp
    };
    const nextMembers = members.slice();
    nextMembers[index] = revoked;

    const patch = { members: nextMembers };
    // Rotating the legacy owner bootstrap hash when the owner seat is revoked keeps
    // the shared org access code from minting sessions for a removed principal.
    if (target.userId === (ensured.billing.signupUserId || "user-owner") || target.role === "owner") {
      if (ensured.billing.accessCodeHash && target.accessCodeHash === ensured.billing.accessCodeHash) {
        patch.accessCodeHash = "";
      }
    }

    const result = await this.upsert(key, patch);
    if (!result.ok) {
      return result;
    }

    return {
      ok: true,
      status: 200,
      member: toPublicMember(revoked),
      members: nextMembers.map(toPublicMember),
      revokedPrincipal: {
        orgId: key,
        userId: target.userId
      },
      seatLimit: Number(result.billing.seatLimit) || 0,
      seatUsed: countOccupiedSeats(nextMembers),
      billing: result.billing,
      persistence: result.persistence
    };
  }

  async recordAccessCodeSignIn(accessCode) {
    await this.#ensureLoaded();
    const code = sanitizeString(accessCode, 256) || "";
    if (!code) {
      return { ok: false, status: 422, error: "Access code is required" };
    }

    const hash = hashAccessCode(code);
    for (const [orgId, record] of this.#records.entries()) {
      const members = ensureOwnerMemberList(record.members, {
        orgId,
        signupUserId: record.signupUserId || "user-owner",
        accessCodeHash: record.accessCodeHash || "",
        orgDisplayName: record.orgDisplayName || "",
        now: this.#now
      });
      const index = members.findIndex((member) => member.accessCodeHash === hash && member.status !== "revoked");
      if (index < 0) {
        continue;
      }

      const member = members[index];
      if (!isAccessCodeLive(member, this.#now)) {
        continue;
      }
      const consumed = member.accessCodePolicy === "single_use";
      const nextMember = {
        ...member,
        status: "active",
        joinedAt: member.joinedAt || toIso(this.#now()),
        accessCodeHash: consumed ? "" : member.accessCodeHash
      };
      if (member.status === "active" && member.joinedAt && !consumed) {
        return {
          ok: true,
          status: 200,
          alreadyJoined: true,
          member: toPublicMember(member),
          billing: clone(record)
        };
      }

      const nextMembers = members.slice();
      nextMembers[index] = nextMember;
      const result = await this.upsert(orgId, { members: nextMembers });
      if (!result.ok) {
        return result;
      }
      return {
        ok: true,
        status: 200,
        member: toPublicMember(nextMembers[index]),
        billing: result.billing,
        persistence: result.persistence
      };
    }

    return { ok: false, status: 404, error: "Access code not found" };
  }

  findMemberForPrincipal(orgId, userId) {
    const key = sanitizeString(orgId, 128) || "";
    const uid = sanitizeString(userId, 128) || "";
    if (!key || !uid) {
      return null;
    }
    const record = this.#records.get(key);
    if (!record) {
      return null;
    }
    const members = ensureOwnerMemberList(record.members, {
      orgId: key,
      signupUserId: record.signupUserId || "user-owner",
      accessCodeHash: record.accessCodeHash || "",
      orgDisplayName: record.orgDisplayName || "",
      now: this.#now
    });
    return members.find((member) => member.userId === uid && member.status !== "revoked") || null;
  }

  async incrementSmsUsage(orgId, { count = 1 } = {}) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const current = ensured.billing;
    const nextUsed = Math.max(0, Number(current.smsUsedPeriod) || 0) + Math.max(1, Number(count) || 1);
    return this.upsert(key, {
      smsUsedPeriod: nextUsed,
      smsUsageUpdatedAt: toIso(this.#now())
    });
  }

  /**
   * Counts one successful voice estimate. Free is capped per UTC month.
   * Pro is unlimited and still records usage. A stale month rolls to zero
   * before the check, so the first estimate of a new month is allowed.
   */
  async consumeVoiceEstimate(orgId) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const plan = resolvePlanCatalogEntry(ensured.billing.planId);
    const snapshot = voiceEstimateUsageSnapshot(ensured.billing, plan, { now: this.#now() });
    if (!snapshot.allowed) {
      return {
        ok: false,
        status: 402,
        code: "voice_estimate_limit_reached",
        body: voiceEstimateLimitDeniedPayload(snapshot, plan),
        usage: snapshot
      };
    }

    const nextUsed = snapshot.used + 1;
    const updated = await this.upsert(key, {
      voiceEstimatesUsedPeriod: nextUsed,
      voiceEstimatePeriodStart: snapshot.periodStart
    });
    if (!updated.ok) {
      return updated;
    }

    return {
      ok: true,
      status: 200,
      billing: updated.billing,
      usage: {
        ...snapshot,
        used: nextUsed,
        remaining: snapshot.unlimited || snapshot.limit == null
          ? null
          : Math.max(0, snapshot.limit - nextUsed)
      }
    };
  }

  /** Gives back a reserved estimate when extraction fails before a result. */
  async releaseVoiceEstimate(orgId) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    if (!key) {
      return { ok: false, status: 422, error: "Org id is required" };
    }

    const existing = await this.getByOrgId(key);
    if (!existing.billing) {
      return { ok: true, status: 200, billing: null };
    }

    const plan = resolvePlanCatalogEntry(existing.billing.planId);
    const snapshot = voiceEstimateUsageSnapshot(existing.billing, plan, { now: this.#now() });
    if (snapshot.used <= 0) {
      return { ok: true, status: 200, billing: existing.billing, usage: snapshot };
    }

    return this.upsert(key, {
      voiceEstimatesUsedPeriod: snapshot.used - 1,
      voiceEstimatePeriodStart: snapshot.periodStart
    });
  }

  async resetSmsPeriod(orgId, { periodStart, periodEnd, smsIncludedMonthly } = {}) {
    const key = sanitizeString(orgId, 128) || "";
    return this.upsert(key, {
      smsUsedPeriod: 0,
      periodStart: sanitizeString(periodStart, 64) || toIso(this.#now()),
      periodEnd: sanitizeString(periodEnd, 64) || "",
      ...(Number.isFinite(Number(smsIncludedMonthly))
        ? { smsIncludedMonthly: Number(smsIncludedMonthly) }
        : {}),
      smsUsageUpdatedAt: toIso(this.#now())
    });
  }

  async hasProcessedWebhookEvent(eventId) {
    await this.#ensureLoaded();
    const id = sanitizeString(eventId, 256) || "";
    if (!id) {
      return false;
    }
    for (const record of this.#records.values()) {
      if (Array.isArray(record.processedWebhookEventIds) && record.processedWebhookEventIds.includes(id)) {
        return true;
      }
    }
    return false;
  }

  async markWebhookEventProcessed(orgId, eventId) {
    const key = sanitizeString(orgId, 128) || "";
    const id = sanitizeString(eventId, 256) || "";
    if (!key || !id) {
      return { ok: false, status: 422, error: "orgId and eventId are required" };
    }

    const ensured = await this.getOrCreate(key);
    if (!ensured.ok) {
      return ensured;
    }

    const existing = Array.isArray(ensured.billing.processedWebhookEventIds)
      ? ensured.billing.processedWebhookEventIds
      : [];
    if (existing.includes(id)) {
      return { ok: true, status: 200, billing: ensured.billing, duplicate: true };
    }

    const nextIds = [...existing, id].slice(-100);
    return this.upsert(key, { processedWebhookEventIds: nextIds });
  }

  async findOrgByBillingEmail(email) {
    await this.#ensureLoaded();
    const normalized = normalizeBillingEmail(email);
    if (!normalized) {
      return { billing: null, persistence: clone(this.#lastPersistence) };
    }

    for (const record of this.#records.values()) {
      if (normalizeBillingEmail(record.billingEmail) === normalized) {
        return {
          billing: clone(record),
          persistence: clone(this.#lastPersistence)
        };
      }
    }

    return { billing: null, persistence: clone(this.#lastPersistence) };
  }

  async createPendingSignup({
    orgDisplayName,
    email,
    planId = "free",
    interval = "month",
    clientKey = "",
    codeTtlMs = 15 * 60 * 1000,
    maxStartsPerEmailPerHour = 3,
    maxStartsPerClientPerHour = 8
  } = {}) {
    await this.#ensureLoaded();
    this.#purgeExpiredPendingSignups();

    const orgName = sanitizeString(orgDisplayName, 256) || "";
    const normalizedEmail = normalizeBillingEmail(email);
    const emailValidation = validateSignupEmail(email);
    if (!orgName) {
      return { ok: false, status: 422, error: "Company name is required", code: "org_name_required" };
    }
    if (!emailValidation.ok) {
      return { ok: false, status: 422, error: emailValidation.error, code: emailValidation.code };
    }

    const existing = await this.findOrgByBillingEmail(normalizedEmail);
    if (existing.billing && isAbandonedIncompleteSignup(existing.billing)) {
      await this.deleteAbandonedIncompleteOrg(existing.billing.orgId);
    } else if (existing.billing) {
      return {
        ok: false,
        status: 409,
        error: "This email already has a Tradeflow workspace. Join with your access code or contact support.",
        code: "email_org_exists",
        orgId: existing.billing.orgId,
        planId: existing.billing.planId,
        billingStatus: existing.billing.billingStatus
      };
    }

    const nowMs = this.#now().getTime();
    const hourAgo = nowMs - 60 * 60 * 1000;
    const emailStarts = [...this.#pendingSignups.values()].filter((entry) => {
      return entry.email === normalizedEmail && Date.parse(entry.createdAt) >= hourAgo;
    }).length;
    if (emailStarts >= maxStartsPerEmailPerHour) {
      return {
        ok: false,
        status: 429,
        error: "Too many signup attempts for this email. Try again later.",
        code: "signup_rate_limited"
      };
    }

    const normalizedClientKey = sanitizeString(clientKey, 128) || "";
    if (normalizedClientKey) {
      const clientStarts = [...this.#pendingSignups.values()].filter((entry) => {
        return entry.clientKey === normalizedClientKey && Date.parse(entry.createdAt) >= hourAgo;
      }).length;
      if (clientStarts >= maxStartsPerClientPerHour) {
        return {
          ok: false,
          status: 429,
          error: "Too many signup attempts from this device. Try again later.",
          code: "signup_rate_limited"
        };
      }
    }

    // Supersede prior open challenges for the same email (kept for rate accounting).
    for (const [id, entry] of this.#pendingSignups.entries()) {
      if (entry.email === normalizedEmail && OPEN_SIGNUP_STATUSES.has(entry.status)) {
        this.#pendingSignups.set(id, {
          ...entry,
          status: "superseded",
          codeHash: "",
          checkoutSessionId: ""
        });
      }
    }

    const pendingSignupId = `psu_${randomBytes(12).toString("hex")}`;
    const code = String(randomBytes(3).readUIntBE(0, 3) % 1_000_000).padStart(6, "0");
    const createdAt = toIso(this.#now());
    const expiresAt = toIso(new Date(nowMs + Math.max(60_000, Number(codeTtlMs) || 900_000)));
    const normalizedPlan = canonicalizePlanId(sanitizeString(planId, 32), { fallback: "free" });
    const normalizedInterval = sanitizeString(interval, 16)?.toLowerCase() === "year" ? "year" : "month";
    const pending = {
      pendingSignupId,
      status: "pending",
      orgDisplayName: orgName,
      email: normalizedEmail,
      planId: normalizedPlan === "pro" ? "pro" : "free",
      interval: normalizedInterval,
      codeHash: hashSignupVerificationCode(code),
      attempts: 0,
      clientKey: normalizedClientKey,
      createdAt,
      expiresAt,
      lastSentAt: createdAt
    };
    this.#pendingSignups.set(pendingSignupId, pending);
    const persistence = await this.#persist();
    if (!persistence.persisted) {
      this.#pendingSignups.delete(pendingSignupId);
      return {
        ok: false,
        status: 503,
        error: "Unable to persist signup challenge",
        persistence
      };
    }

    return {
      ok: true,
      status: 200,
      pendingSignupId,
      email: normalizedEmail,
      emailMasked: maskEmail(normalizedEmail),
      orgDisplayName: orgName,
      expiresAt,
      verificationCode: code,
      persistence
    };
  }

  async cancelPendingSignup(pendingSignupId) {
    await this.#ensureLoaded();
    const id = sanitizeString(pendingSignupId, 128) || "";
    if (!id || !this.#pendingSignups.has(id)) {
      return { ok: true, status: 200, cancelled: false };
    }
    this.#pendingSignups.delete(id);
    const persistence = await this.#persist();
    return { ok: true, status: 200, cancelled: true, persistence };
  }

  /**
   * Verify the email confirmation code and mark the challenge as confirming.
   * Does NOT delete the pending row — callers must finishPendingSignup after
   * org + access-code creation succeeds, or abortPendingSignupConfirm on failure,
   * so a crash mid-create remains recoverable.
   */
  async beginConfirmPendingSignup({ pendingSignupId, code, maxAttempts = 5 } = {}) {
    await this.#ensureLoaded();
    this.#purgeExpiredPendingSignups();

    const id = sanitizeString(pendingSignupId, 128) || "";
    const normalizedCode = sanitizeString(code, 32) || "";
    if (!id || !normalizedCode) {
      return {
        ok: false,
        status: 422,
        error: "Confirmation requires pendingSignupId and code",
        code: "confirm_required"
      };
    }

    if (this.#confirmLocks.has(id)) {
      return {
        ok: false,
        status: 409,
        error: "Confirmation already in progress. Wait a moment and retry.",
        code: "confirm_in_flight"
      };
    }
    this.#confirmLocks.add(id);
    let holdConfirmLock = false;

    try {
      const pending = this.#pendingSignups.get(id);
      if (!pending || (pending.status !== "pending" && pending.status !== "confirming")) {
        return {
          ok: false,
          status: 404,
          error: "Signup confirmation expired or not found. Start again.",
          code: "pending_not_found"
        };
      }

      if (pending.status === "confirming") {
        return {
          ok: false,
          status: 409,
          error: "Confirmation already in progress. Wait a moment and retry.",
          code: "confirm_in_flight"
        };
      }

      const expiresMs = Date.parse(pending.expiresAt);
      if (!Number.isFinite(expiresMs) || expiresMs <= this.#now().getTime()) {
        this.#pendingSignups.delete(id);
        await this.#persist();
        return {
          ok: false,
          status: 410,
          error: "Confirmation code expired. Start signup again.",
          code: "pending_expired"
        };
      }

      const existing = await this.findOrgByBillingEmail(pending.email);
      // A prior confirm may have created the org then failed before finish —
      // allow recovery by returning that orgId instead of hard-blocking.
      const existingOrgId = existing.billing?.orgId || "";

      const expectedHash = pending.codeHash;
      const providedHash = hashSignupVerificationCode(normalizedCode);
      if (!expectedHash || expectedHash !== providedHash) {
        const attempts = Number(pending.attempts) + 1;
        pending.attempts = attempts;
        if (attempts >= maxAttempts) {
          this.#pendingSignups.delete(id);
          await this.#persist();
          return {
            ok: false,
            status: 429,
            error: "Too many invalid confirmation attempts. Start signup again.",
            code: "confirm_locked"
          };
        }
        this.#pendingSignups.set(id, pending);
        await this.#persist();
        return {
          ok: false,
          status: 401,
          error: "Invalid confirmation code",
          code: "invalid_code",
          attemptsRemaining: Math.max(0, maxAttempts - attempts)
        };
      }

      const next = {
        ...pending,
        status: "confirming"
      };
      this.#pendingSignups.set(id, next);
      const persistence = await this.#persist();
      holdConfirmLock = true;
      return {
        ok: true,
        status: 200,
        pendingSignupId: id,
        orgDisplayName: pending.orgDisplayName,
        email: pending.email,
        planId: pending.planId || "free",
        interval: pending.interval || "month",
        existingOrgId,
        persistence
      };
    } catch (error) {
      throw error;
    } finally {
      if (!holdConfirmLock) {
        this.#confirmLocks.delete(id);
      }
    }
  }

  async markAwaitingPayment(pendingSignupId, {
    checkoutSessionId,
    stripeCustomerId = "",
    ttlMs = 24 * 60 * 60 * 1000
  } = {}) {
    await this.#ensureLoaded();
    const id = sanitizeString(pendingSignupId, 128) || "";
    const sessionId = sanitizeString(checkoutSessionId, 256) || "";
    const pending = id ? this.#pendingSignups.get(id) : null;
    if (!pending || !sessionId) {
      return { ok: false, status: 404, error: "Signup challenge not found" };
    }
    const next = {
      ...pending,
      status: "awaiting_payment",
      codeHash: "",
      checkoutSessionId: sessionId,
      stripeCustomerId: sanitizeString(stripeCustomerId, 256) || "",
      expiresAt: toIso(new Date(this.#now().getTime() + Math.max(60_000, Number(ttlMs) || 0)))
    };
    this.#pendingSignups.set(id, next);
    this.#confirmLocks.delete(id);
    const persistence = await this.#persist();
    if (!persistence.persisted) {
      return { ok: false, status: 503, error: "Unable to persist checkout challenge", persistence };
    }
    return { ok: true, status: 200, pending: { ...next }, persistence };
  }

  findPendingByCheckoutSessionId(checkoutSessionId) {
    const sessionId = sanitizeString(checkoutSessionId, 256) || "";
    if (!sessionId) {
      return null;
    }
    for (const entry of this.#pendingSignups.values()) {
      if (entry.checkoutSessionId === sessionId && entry.status === "awaiting_payment") {
        return { ...entry };
      }
    }
    return null;
  }

  async releasePendingCheckout(checkoutSessionId) {
    await this.#ensureLoaded();
    const sessionId = sanitizeString(checkoutSessionId, 256) || "";
    let released = false;
    for (const [id, entry] of this.#pendingSignups.entries()) {
      if (entry.checkoutSessionId === sessionId && entry.status === "awaiting_payment") {
        this.#pendingSignups.set(id, {
          ...entry,
          status: "released",
          checkoutSessionId: ""
        });
        released = true;
      }
    }
    const persistence = released ? await this.#persist() : clone(this.#lastPersistence);
    return { ok: true, released, persistence };
  }

  async deleteAbandonedIncompleteOrg(orgId) {
    await this.#ensureLoaded();
    const key = sanitizeString(orgId, 128) || "";
    const record = key ? this.#records.get(key) : null;
    if (!record || !isAbandonedIncompleteSignup(record)) {
      return { ok: true, deleted: false };
    }
    this.#records.delete(key);
    this.#reindexAccessCodes();
    const persistence = await this.#persist();
    return { ok: Boolean(persistence.persisted), deleted: true, persistence };
  }

  async finishPendingSignup(pendingSignupId) {
    await this.#ensureLoaded();
    const id = sanitizeString(pendingSignupId, 128) || "";
    try {
      if (id && this.#pendingSignups.has(id)) {
        this.#pendingSignups.delete(id);
        const persistence = await this.#persist();
        return { ok: true, status: 200, persistence };
      }
      return { ok: true, status: 200, alreadyGone: true };
    } finally {
      if (id) {
        this.#confirmLocks.delete(id);
      }
    }
  }

  async abortPendingSignupConfirm(pendingSignupId) {
    await this.#ensureLoaded();
    const id = sanitizeString(pendingSignupId, 128) || "";
    try {
      const pending = id ? this.#pendingSignups.get(id) : null;
      if (pending && pending.status === "confirming") {
        this.#pendingSignups.set(id, {
          ...pending,
          status: "pending"
        });
        const persistence = await this.#persist();
        return { ok: true, status: 200, restored: true, persistence };
      }
      return { ok: true, status: 200, restored: false };
    } finally {
      if (id) {
        this.#confirmLocks.delete(id);
      }
    }
  }

  /** @deprecated Prefer beginConfirmPendingSignup + finish/abort for recoverable creates. */
  async confirmPendingSignup(options = {}) {
    const begun = await this.beginConfirmPendingSignup(options);
    if (!begun.ok) {
      return begun;
    }
    await this.finishPendingSignup(begun.pendingSignupId);
    return {
      ok: true,
      status: 200,
      orgDisplayName: begun.orgDisplayName,
      email: begun.email,
      persistence: begun.persistence
    };
  }

  #purgeExpiredPendingSignups() {
    const nowMs = this.#now().getTime();
    const rateWindowMs = 60 * 60 * 1000;
    let changed = false;
    for (const [id, entry] of this.#pendingSignups.entries()) {
      const createdMs = Date.parse(entry?.createdAt);
      const expiresMs = Date.parse(entry?.expiresAt);
      const outsideRateWindow = Number.isFinite(createdMs) && createdMs < (nowMs - rateWindowMs);
      const expiredPending = entry?.status === "pending"
        && (!Number.isFinite(expiresMs) || expiresMs <= nowMs);
      const expiredCheckout = entry?.status === "awaiting_payment"
        && (!Number.isFinite(expiresMs) || expiresMs <= nowMs);
      const staleTerminal = entry?.status !== "pending"
        && entry?.status !== "awaiting_payment"
        && outsideRateWindow;
      if (expiredPending || expiredCheckout || staleTerminal || !Number.isFinite(createdMs)) {
        this.#pendingSignups.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  getPersistenceSnapshot() {

    return clone(this.#lastPersistence);
  }

  /** Ensure the on-disk snapshot is loaded (for sync access-code auth). */
  async warm() {
    await this.#ensureLoaded();
    return clone(this.#lastPersistence);
  }

  async #ensureLoaded() {
    if (this.#loaded) {
      return;
    }
    if (!this.#loadPromise) {
      this.#loadPromise = this.#loadFromDisk();
    }
    await this.#loadPromise;
  }

  async #loadFromDisk() {
    try {
      const raw = await readFile(this.#filePath, "utf8");
      const parsed = tryParseJson(raw);
      if (!parsed || !isStoreSnapshot(parsed)) {
        await quarantineCorruptStoreFile(this.#filePath);
        this.#records = new Map();
        this.#accessCodeIndex = new Map();
        this.#pendingSignups = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "corrupt_store_recovered"
        });
        return;
      }

      const records = new Map();
      const entries = Array.isArray(parsed.orgs) ? parsed.orgs : [];
      for (const rawEntry of entries) {
        const normalized = normalizeBillingRecord(rawEntry?.orgId, rawEntry, { now: this.#now });
        if (!normalized) {
          continue;
        }
        records.set(normalized.orgId, normalized);
      }

      this.#records = records;
      this.#reindexAccessCodes();
      this.#pendingSignups = loadPendingSignups(parsed.pendingSignups, { now: this.#now });
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        this.#records = new Map();
        this.#accessCodeIndex = new Map();
        this.#pendingSignups = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "new_store"
        });
        return;
      }

      this.#records = new Map();
      this.#accessCodeIndex = new Map();
      this.#pendingSignups = new Map();
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: false,
        reason: "snapshot_file_read_failed",
        detail: String(error?.message || error || "read_failed").slice(0, 256)
      });
    } finally {
      this.#loaded = true;
      this.#loadPromise = null;
    }
  }

  #reindexAccessCodes() {
    const index = new Map();
    const principals = new Map();
    for (const record of this.#records.values()) {
      const members = ensureOwnerMemberList(record.members, {
        orgId: record.orgId,
        signupUserId: record.signupUserId || "user-owner",
        accessCodeHash: record.accessCodeHash || "",
        orgDisplayName: record.orgDisplayName || "",
        now: this.#now
      });

      for (const member of members) {
        if (!isAccessCodeLive(member, this.#now)) {
          continue;
        }
        index.set(member.accessCodeHash, record.orgId);
        principals.set(member.accessCodeHash, {
          orgId: record.orgId,
          userId: member.userId
        });
      }

      // Legacy single-hash field remains valid for owner bootstrap / PR #88 reissue.
      if (record.accessCodeHash && !principals.has(record.accessCodeHash)) {
        index.set(record.accessCodeHash, record.orgId);
        principals.set(record.accessCodeHash, {
          orgId: record.orgId,
          userId: record.signupUserId || "user-owner"
        });
      }
    }
    this.#accessCodeIndex = index;
    this.#accessCodePrincipals = principals;
  }

  async #persist() {
    this.#purgeExpiredPendingSignups();
    const payload = {
      version: 1,
      orgs: Array.from(this.#records.values()),
      pendingSignups: Array.from(this.#pendingSignups.values()).map((entry) => ({
        pendingSignupId: entry.pendingSignupId,
        status: entry.status,
        orgDisplayName: entry.orgDisplayName,
        email: entry.email,
        planId: entry.planId || "free",
        interval: entry.interval || "month",
        checkoutSessionId: entry.checkoutSessionId || "",
        stripeCustomerId: entry.stripeCustomerId || "",
        codeHash: entry.codeHash,
        attempts: entry.attempts,
        clientKey: entry.clientKey,
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
        lastSentAt: entry.lastSentAt
      }))
    };

    this.#writeQueue = this.#writeQueue.then(async () => {
      const written = await writeAtomicFile(this.#filePath, JSON.stringify(payload, null, 2));
      if (!written) {
        return createPersistenceStatus({
          attempted: true,
          persisted: false,
          reason: "file_write_failed"
        });
      }
      return createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    });

    const status = await this.#writeQueue;
    this.#lastPersistence = status;
    return clone(status);
  }
}

export function normalizeBillingRecord(orgId, raw = {}, { now = () => new Date() } = {}) {
  const key = sanitizeString(orgId, 128) || sanitizeString(raw?.orgId, 128) || "";
  if (!key) {
    return null;
  }

  const plan = resolvePlanCatalogEntry(raw?.planId);
  const billingStatus = sanitizeString(raw?.billingStatus, 32)?.toLowerCase() || "free";
  const timestamp = toIso(now());

  return {
    orgId: key,
    billingStatus: billingStatus || "free",
    planId: plan.planId,
    stripeCustomerId: sanitizeString(raw?.stripeCustomerId, 256) || "",
    stripeSubscriptionId: sanitizeString(raw?.stripeSubscriptionId, 256) || "",
    stripeSmsSubscriptionItemId: sanitizeString(raw?.stripeSmsSubscriptionItemId, 256) || "",
    seatLimit: Number.isFinite(Number(raw?.seatLimit)) ? Number(raw.seatLimit) : plan.seatLimit,
    smsIncludedMonthly: Number.isFinite(Number(raw?.smsIncludedMonthly))
      ? Number(raw.smsIncludedMonthly)
      : plan.smsIncludedMonthly,
    smsUsedPeriod: Math.max(0, Number(raw?.smsUsedPeriod) || 0),
    voiceEstimatesUsedPeriod: Math.max(0, Number(raw?.voiceEstimatesUsedPeriod) || 0),
    voiceEstimatePeriodStart: sanitizeString(raw?.voiceEstimatePeriodStart, 64) || "",
    periodStart: sanitizeString(raw?.periodStart, 64) || "",
    periodEnd: sanitizeString(raw?.periodEnd, 64) || "",
    pastDueSince: sanitizeString(raw?.pastDueSince, 64) || "",
    billingEmail: sanitizeString(raw?.billingEmail, 320) || "",
    orgDisplayName: sanitizeString(raw?.orgDisplayName, 256) || "",
    accessCodeHash: sanitizeString(raw?.accessCodeHash, 128) || "",
    pendingCheckoutSessionId: sanitizeString(raw?.pendingCheckoutSessionId, 256) || "",
    signupAccessCodeIssuedAt: sanitizeString(raw?.signupAccessCodeIssuedAt, 64) || "",
    pendingAccessCodeDelivery: sanitizeString(raw?.pendingAccessCodeDelivery, 256) || "",
    signupUserId: sanitizeString(raw?.signupUserId, 128) || "",
    members: Array.isArray(raw?.members)
      ? raw.members.map((entry) => normalizeMemberRecord(entry, { now })).filter(Boolean)
      : [],
    processedWebhookEventIds: Array.isArray(raw?.processedWebhookEventIds)
      ? raw.processedWebhookEventIds.map((id) => sanitizeString(id, 256)).filter(Boolean).slice(-100)
      : [],
    smsUsageUpdatedAt: sanitizeString(raw?.smsUsageUpdatedAt, 64) || "",
    createdAt: sanitizeString(raw?.createdAt, 64) || timestamp,
    updatedAt: timestamp
  };
}

export function normalizeMemberRecord(raw = {}, { now = () => new Date() } = {}) {
  const memberId = sanitizeString(raw?.memberId, 128) || "";
  const userId = sanitizeString(raw?.userId, 128) || "";
  if (!memberId || !userId) {
    return null;
  }

  const role = sanitizeString(raw?.role, 32)?.toLowerCase() === "owner" ? "owner" : "member";
  const statusRaw = sanitizeString(raw?.status, 32)?.toLowerCase() || "active";
  const status = statusRaw === "invited" || statusRaw === "revoked" ? statusRaw : "active";
  const timestamp = toIso(now());

  return {
    memberId,
    userId,
    displayName: sanitizeString(raw?.displayName, 128) || "",
    role,
    status,
    accessCodeHash: sanitizeString(raw?.accessCodeHash, 128) || "",
    accessCodePolicy: normalizeAccessCodePolicy(raw?.accessCodePolicy),
    accessCodeExpiresAt: sanitizeString(raw?.accessCodeExpiresAt, 64) || "",
    invitedAt: sanitizeString(raw?.invitedAt, 64) || timestamp,
    joinedAt: sanitizeString(raw?.joinedAt, 64) || "",
    revokedAt: sanitizeString(raw?.revokedAt, 64) || "",
    createdByUserId: sanitizeString(raw?.createdByUserId, 128) || ""
  };
}

export function toPublicMember(member) {
  if (!member) {
    return null;
  }
  return {
    memberId: member.memberId || "",
    userId: member.userId || "",
    displayName: member.displayName || "",
    role: member.role || "member",
    status: member.status || "active",
    invitedAt: member.invitedAt || "",
    joinedAt: member.joinedAt || "",
    revokedAt: member.revokedAt || "",
    createdByUserId: member.createdByUserId || "",
    hasAccessCode: Boolean(member.accessCodeHash),
    accessCodePolicy: member.accessCodePolicy || "legacy",
    accessCodeExpiresAt: member.accessCodeExpiresAt || ""
  };
}

export function normalizeAccessCodePolicy(value) {
  const policy = sanitizeString(value, 32)?.toLowerCase() || "";
  if (policy === "single_use" || policy === "rotatable" || policy === "legacy") {
    return policy;
  }
  return "legacy";
}

export function isAccessCodeLive(member, now = () => new Date()) {
  if (!member?.accessCodeHash || member.status === "revoked") {
    return false;
  }
  const expiresAt = sanitizeString(member.accessCodeExpiresAt, 64) || "";
  if (!expiresAt) {
    return true;
  }
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) {
    return false;
  }
  const current = typeof now === "function" ? now() : now;
  return expiresMs > current.getTime();
}

export function countOccupiedSeats(members = []) {
  return (Array.isArray(members) ? members : []).filter((member) => {
    const status = member?.status || "active";
    return status === "active" || status === "invited";
  }).length;
}

export function ensureOwnerMemberList(members, {
  orgId,
  signupUserId = "user-owner",
  accessCodeHash = "",
  orgDisplayName = "",
  now = () => new Date()
} = {}) {
  const list = Array.isArray(members)
    ? members.map((entry) => normalizeMemberRecord(entry, { now })).filter(Boolean)
    : [];
  const ownerUserId = sanitizeString(signupUserId, 128) || "user-owner";
  const existingOwner = list.find((member) => member.role === "owner" || member.userId === ownerUserId);
  if (existingOwner) {
    if (accessCodeHash && !existingOwner.accessCodeHash && existingOwner.status !== "revoked") {
      existingOwner.accessCodeHash = accessCodeHash;
    }
    return list;
  }

  const ownerMemberId = `mem_owner_${sanitizeString(orgId, 64) || "org"}`.slice(0, 128);
  list.unshift(normalizeMemberRecord({
    memberId: ownerMemberId,
    userId: ownerUserId,
    displayName: sanitizeString(orgDisplayName, 128) || "Owner",
    role: "owner",
    status: "active",
    accessCodeHash: sanitizeString(accessCodeHash, 128) || "",
    invitedAt: toIso(now()),
    joinedAt: toIso(now()),
    createdByUserId: "system"
  }, { now }));
  return list;
}

export function memberCanManageTeam(member) {
  return Boolean(member && member.role === "owner" && member.status !== "revoked");
}


export function normalizeBillingEmail(email) {
  return sanitizeString(String(email || "").trim().toLowerCase(), 320) || "";
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "sharklasers.com",
  "tempmail.com",
  "10minutemail.com",
  "trashmail.com",
  "yopmail.com",
  "discard.email",
  "getnada.com"
]);

export function validateSignupEmail(email) {
  const normalized = normalizeBillingEmail(email);
  if (!normalized) {
    return { ok: false, error: "Work email is required", code: "email_required" };
  }
  // Practical mailbox check — not full RFC; blocks spaces and requires domain+TLD.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 320) {
    return { ok: false, error: "Enter a valid work email address", code: "email_invalid" };
  }
  const domain = normalized.split("@").pop() || "";
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return {
      ok: false,
      error: "Use a real company or work email — temporary addresses are not allowed",
      code: "email_disposable"
    };
  }
  return { ok: true, email: normalized };
}

export function maskEmail(email) {
  const normalized = normalizeBillingEmail(email);
  const at = normalized.indexOf("@");
  if (at <= 0) {
    return "";
  }
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (local.length <= 2) {
    return `${local[0] || "*"}***@${domain}`;
  }
  return `${local[0]}***${local.slice(-1)}@${domain}`;
}

export function hashSignupVerificationCode(code) {
  return createHash("sha256")
    .update(`tradeflow-signup-verify|${sanitizeString(code, 32) || ""}`, "utf8")
    .digest("hex");
}

function loadPendingSignups(rawList, { now = () => new Date() } = {}) {
  const map = new Map();
  const nowMs = now().getTime();
  const rateWindowMs = 60 * 60 * 1000;
  if (!Array.isArray(rawList)) {
    return map;
  }
  for (const raw of rawList) {
    const pendingSignupId = sanitizeString(raw?.pendingSignupId, 128) || "";
    const email = normalizeBillingEmail(raw?.email);
    const codeHash = sanitizeString(raw?.codeHash, 128) || "";
    // Crash mid-confirm leaves status=confirming with no in-memory lock — reopen as pending.
    const rawStatus = sanitizeString(raw?.status, 32) || "pending";
    const status = rawStatus === "confirming" ? "pending" : rawStatus;
    const createdAt = sanitizeString(raw?.createdAt, 64) || toIso(now());
    const createdMs = Date.parse(createdAt);
    const expiresAt = sanitizeString(raw?.expiresAt, 64) || "";
    const expiresMs = Date.parse(expiresAt);
    if (!pendingSignupId || !email || !Number.isFinite(createdMs)) {
      continue;
    }
    const checkoutSessionId = sanitizeString(raw?.checkoutSessionId, 256) || "";
    if (status === "pending") {
      if (!codeHash || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
        continue;
      }
    } else if (status === "awaiting_payment") {
      if (!checkoutSessionId || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
        continue;
      }
    } else if (createdMs < (nowMs - rateWindowMs)) {
      continue;
    }
    map.set(pendingSignupId, {
      pendingSignupId,
      status,
      orgDisplayName: sanitizeString(raw?.orgDisplayName, 256) || "",
      planId: sanitizeString(raw?.planId, 32)?.toLowerCase() || "free",
      interval: sanitizeString(raw?.interval, 16)?.toLowerCase() === "year" ? "year" : "month",
      checkoutSessionId,
      stripeCustomerId: sanitizeString(raw?.stripeCustomerId, 256) || "",
      email,
      codeHash,
      attempts: Math.max(0, Number(raw?.attempts) || 0),
      clientKey: sanitizeString(raw?.clientKey, 128) || "",
      createdAt,
      expiresAt: expiresAt || createdAt,
      lastSentAt: sanitizeString(raw?.lastSentAt, 64) || createdAt
    });
  }
  return map;
}

export function hashAccessCode(accessCode) {
  return createHash("sha256")
    .update(`tradeflow-access|${sanitizeString(accessCode, 256) || ""}`, "utf8")
    .digest("hex");
}

function createPersistenceStatus({ attempted, persisted, reason, detail }) {
  const status = {
    attempted: Boolean(attempted),
    persisted: Boolean(persisted),
    reason: sanitizeString(reason, 128) || "unknown"
  };
  if (detail) {
    status.detail = sanitizeString(detail, 256);
  }
  return Object.freeze(status);
}

function tryParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStoreSnapshot(value) {
  return Boolean(value && typeof value === "object" && Number(value.version) === 1 && Array.isArray(value.orgs));
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}

async function writeAtomicFile(filePath, contents) {
  const directory = dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(tempPath, contents, "utf8");
    await rename(tempPath, filePath);
    return true;
  } catch {
    try {
      await unlink(tempPath);
    } catch {
      // ignore cleanup failures
    }
    return false;
  }
}

async function quarantineCorruptStoreFile(filePath) {
  const quarantinePath = `${filePath}.corrupt.${Date.now()}`;
  try {
    await rename(filePath, quarantinePath);
    return true;
  } catch {
    return false;
  }
}
