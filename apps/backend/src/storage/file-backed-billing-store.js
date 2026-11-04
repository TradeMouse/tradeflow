import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { sanitizeString } from "../sanitize-string.js";
import { resolvePlanCatalogEntry } from "../billing/plans.js";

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
   * Returns existing record or creates a comped Pilot (free) default.
   * Existing orgs without a row stay entitled until they card Starter.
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
      if (member.status === "active" && member.joinedAt) {
        return {
          ok: true,
          status: 200,
          alreadyJoined: true,
          member: toPublicMember(member),
          billing: clone(record)
        };
      }

      const nextMembers = members.slice();
      nextMembers[index] = {
        ...member,
        status: "active",
        joinedAt: member.joinedAt || toIso(this.#now())
      };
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
      this.#lastPersistence = createPersistenceStatus({
        attempted: true,
        persisted: true,
        reason: "durable"
      });
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        this.#records = new Map();
        this.#accessCodeIndex = new Map();
        this.#lastPersistence = createPersistenceStatus({
          attempted: true,
          persisted: true,
          reason: "new_store"
        });
        return;
      }

      this.#records = new Map();
      this.#accessCodeIndex = new Map();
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
        if (!member.accessCodeHash || member.status === "revoked") {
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
    const payload = {
      version: 1,
      orgs: Array.from(this.#records.values())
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
    periodStart: sanitizeString(raw?.periodStart, 64) || "",
    periodEnd: sanitizeString(raw?.periodEnd, 64) || "",
    pastDueSince: sanitizeString(raw?.pastDueSince, 64) || "",
    billingEmail: sanitizeString(raw?.billingEmail, 320) || "",
    orgDisplayName: sanitizeString(raw?.orgDisplayName, 256) || "",
    accessCodeHash: sanitizeString(raw?.accessCodeHash, 128) || "",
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
    hasAccessCode: Boolean(member.accessCodeHash)
  };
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
