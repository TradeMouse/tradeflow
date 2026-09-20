import { createHash, randomBytes } from "node:crypto";
import { decodeRouteParam } from "../utils/route-params.js";

export function createPublicCustomerSignOffSupport({
  getStore,
  readOptionalJsonBody,
  writeJson,
  sanitizeString,
  roundMoney,
  toFiniteNumber,
  customerSignOffTokenTtlMs,
  customerSignOffPageBaseUrl
} = {}) {
  function parsePublicCustomerSignOffRoute(pathname) {
    const approveMatch = /^\/api\/public\/customer-signoffs\/([^/]+)\/approve$/.exec(pathname);
    if (approveMatch) {
      return {
        action: "approve",
        token: sanitizeString(decodeRouteParam(approveMatch[1]), 256) || ""
      };
    }

    const lookupMatch = /^\/api\/public\/customer-signoffs\/([^/]+)$/.exec(pathname);
    if (lookupMatch) {
      return {
        action: "lookup",
        token: sanitizeString(decodeRouteParam(lookupMatch[1]), 256) || ""
      };
    }

    return null;
  }

  function createCustomerSignOffIssue({ requestOrigin, channel }) {
    const token = createCustomerSignOffToken();
    const issuedAt = new Date().toISOString();
    return {
      token,
      tokenHash: hashCustomerSignOffToken(token),
      issuedAt,
      expiresAt: new Date(Date.now() + customerSignOffTokenTtlMs).toISOString(),
      signOffUrl: buildCustomerSignOffPageUrl({ requestOrigin, token }),
      deliveryChannel: sanitizeString(channel, 64) || ""
    };
  }

  function createCustomerSignOffToken() {
    return randomBytes(32).toString("base64url");
  }

  function hashCustomerSignOffToken(token) {
    return createHash("sha256").update(sanitizeString(token, 256) || "", "utf8").digest("hex");
  }

  function buildCustomerSignOffPageUrl({ requestOrigin, token }) {
    const baseUrl = customerSignOffPageBaseUrl || `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/signoff`;
    const resolved = new URL(baseUrl);
    resolved.searchParams.set("token", token);
    if (!resolved.searchParams.has("api")) {
      resolved.searchParams.set(
        "api",
        `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/api/customer-signoffs`
      );
    }
    return resolved.toString();
  }

  function createCustomerSignOffRecord({ tokenHash, issuedAt, expiresAt, deliveryChannel }) {
    return {
      tokenHash: sanitizeString(tokenHash, 128) || "",
      issuedAt,
      expiresAt,
      status: "pending",
      viewedAt: "",
      signedOffAt: "",
      approvedAt: "",
      approvedByName: "",
      approvalNote: "",
      note: "",
      updatedAt: issuedAt,
      deliveryChannel: sanitizeString(deliveryChannel, 64) || ""
    };
  }

  function normalizeCustomerSignOff(value) {
    if (!value || typeof value !== "object") {
      return null;
    }

    const tokenHash = sanitizeString(value.tokenHash, 128);
    const issuedAt = sanitizeString(value.issuedAt, 64) || "";
    const expiresAt = sanitizeString(value.expiresAt, 64);
    if (!tokenHash || !expiresAt) {
      return null;
    }

    const viewedAt = sanitizeString(value.viewedAt, 64) || sanitizeString(value.viewed_at, 64) || "";
    const approvedAt = sanitizeString(value.approvedAt, 64) || sanitizeString(value.approved_at, 64) || "";
    const signedOffAt = sanitizeString(value.signedOffAt, 64) || sanitizeString(value.signed_off_at, 64) || approvedAt;
    const note = sanitizeString(
      value.note
      || value.customerNote
      || value.message
      || value.customerMessage
      || value.approvalNote,
      2_000
    ) || "";

    return {
      tokenHash,
      issuedAt,
      expiresAt,
      status: sanitizeString(value.status, 64) || "pending",
      viewedAt,
      signedOffAt,
      approvedAt,
      approvedByName: sanitizeString(value.approvedByName, 128) || "",
      approvalNote: sanitizeString(value.approvalNote, 2_000) || note,
      note,
      updatedAt: sanitizeString(value.updatedAt, 64) || sanitizeString(value.updated_at, 64) || "",
      deliveryChannel: sanitizeString(value.deliveryChannel, 64) || ""
    };
  }

  function buildPublicCustomerEstimate(job) {
    const customerName = sanitizeString(job?.customer?.name, 128) || "Customer";
    const tradeType = sanitizeString(job?.tradeType, 128) || "estimate";
    const summary = sanitizeString(job?.summary, 16_000) || "Summary unavailable";
    const recommendedFollowUp = sanitizeString(job?.recommendedFollowUp, 16_000) || "";
    const lineItems = Array.isArray(job?.lineItems) ? job.lineItems : [];
    const publicLineItems = [];
    let total = 0;

    for (const item of lineItems) {
      const description = sanitizeString(item?.description, 256) || "";
      const quantity = toFiniteNumber(item?.quantity, NaN);
      const unitPrice = toFiniteNumber(item?.unitPrice, NaN);
      const lineTotal = Number.isFinite(quantity) && Number.isFinite(unitPrice)
        ? roundMoney(quantity * unitPrice)
        : toFiniteNumber(item?.total, NaN);

      if (!description || !Number.isFinite(lineTotal)) {
        continue;
      }

      total = roundMoney(total + lineTotal);
      publicLineItems.push({
        description,
        quantity: Number.isFinite(quantity) ? quantity : null,
        unitPrice: Number.isFinite(unitPrice) ? unitPrice : null,
        total: lineTotal
      });
    }

    return {
      customerName,
      tradeType,
      summary,
      lineItems: publicLineItems,
      total,
      recommendedFollowUp
    };
  }

  function buildPublicCustomerSignOffView(customerSignOff) {
    return {
      status: sanitizeString(customerSignOff?.status, 64) || "pending",
      issuedAt: sanitizeString(customerSignOff?.issuedAt, 64) || "",
      viewedAt: sanitizeString(customerSignOff?.viewedAt, 64) || "",
      signedOffAt: sanitizeString(customerSignOff?.signedOffAt, 64) || sanitizeString(customerSignOff?.approvedAt, 64) || "",
      expiresAt: sanitizeString(customerSignOff?.expiresAt, 64) || "",
      approvedAt: sanitizeString(customerSignOff?.approvedAt, 64) || "",
      approvedByName: sanitizeString(customerSignOff?.approvedByName, 128) || "",
      approvalNote: sanitizeString(customerSignOff?.approvalNote, 2_000) || sanitizeString(customerSignOff?.note, 2_000) || "",
      note: sanitizeString(customerSignOff?.note, 2_000) || sanitizeString(customerSignOff?.approvalNote, 2_000) || "",
      updatedAt: sanitizeString(customerSignOff?.updatedAt, 64) || "",
      expiredAt: sanitizeString(customerSignOff?.expiredAt, 64) || "",
      deliveryChannel: sanitizeString(customerSignOff?.deliveryChannel, 64) || ""
    };
  }

  function isCustomerSignOffExpired(customerSignOff, nowMs = Date.now()) {
    const expiryTime = Date.parse(sanitizeString(customerSignOff?.expiresAt, 64) || "");
    if (!Number.isFinite(expiryTime)) {
      return false;
    }

    return nowMs >= expiryTime;
  }

  async function handlePublicCustomerSignOffLookupRequest(response, { token }) {
    const tokenHash = hashCustomerSignOffToken(token);
    const lookupResult = await getStore().findByCustomerSignOffTokenHash(tokenHash);
    const customerSignOff = normalizeCustomerSignOff(lookupResult.job?.customerSignOff);

    if (!lookupResult.job || !customerSignOff) {
      writeJson(response, 404, { error: "Customer sign-off not found" });
      return;
    }

    const now = new Date().toISOString();
    const viewedCustomerSignOff = customerSignOff.status === "approved" || customerSignOff.viewedAt
      ? customerSignOff
      : {
          ...customerSignOff,
          status: "viewed",
          viewedAt: now,
          updatedAt: now
        };

    if (isCustomerSignOffExpired(viewedCustomerSignOff) && viewedCustomerSignOff.status !== "approved") {
      writeJson(response, 410, {
        error: "Customer sign-off link expired",
        estimate: buildPublicCustomerEstimate(lookupResult.job),
        customerSignOff: buildPublicCustomerSignOffView(viewedCustomerSignOff)
      });
      return;
    }

    writeJson(response, 200, {
      estimate: buildPublicCustomerEstimate(lookupResult.job),
      customerSignOff: buildPublicCustomerSignOffView(viewedCustomerSignOff)
    });
  }

  async function handlePublicCustomerSignOffApprovalRequest(request, response, { token }) {
    let payload;
    try {
      payload = await readOptionalJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const tokenHash = hashCustomerSignOffToken(token);
    const lookupResult = await getStore().findByCustomerSignOffTokenHash(tokenHash);
    const customerSignOff = normalizeCustomerSignOff(lookupResult.job?.customerSignOff);

    if (!lookupResult.job || !customerSignOff) {
      writeJson(response, 404, { error: "Customer sign-off not found" });
      return;
    }

    if (customerSignOff.status === "approved" || lookupResult.job.status === "customer_signed_off") {
      writeJson(response, 409, {
        error: "Customer sign-off already completed",
        estimate: buildPublicCustomerEstimate(lookupResult.job),
        customerSignOff: buildPublicCustomerSignOffView(customerSignOff)
      });
      return;
    }

    if (isCustomerSignOffExpired(customerSignOff)) {
      writeJson(response, 410, {
        error: "Customer sign-off link expired",
        estimate: buildPublicCustomerEstimate(lookupResult.job),
        customerSignOff: buildPublicCustomerSignOffView(customerSignOff)
      });
      return;
    }

    const now = new Date().toISOString();
    const approvedByName =
      sanitizeString(payload?.approvedByName, 128)
      || sanitizeString(payload?.name, 128)
      || sanitizeString(lookupResult.job.customer?.name, 128)
      || "Customer";
    const approvalNote = sanitizeString(payload?.approvalNote, 2_000) || sanitizeString(payload?.note, 2_000) || "";
    const nextCustomerSignOff = {
      ...customerSignOff,
      status: "approved",
      viewedAt: customerSignOff.viewedAt || now,
      signedOffAt: now,
      approvedAt: now,
      approvedByName,
      approvalNote,
      note: approvalNote,
      updatedAt: now
    };
    const saveResult = await getStore().upsert(lookupResult.orgId, {
      ...lookupResult.job,
      status: "customer_signed_off",
      customerSignOff: nextCustomerSignOff
    });

    if (!saveResult.ok) {
      writeJson(response, saveResult.status, {
        error: saveResult.error,
        estimate: buildPublicCustomerEstimate(lookupResult.job),
        customerSignOff: buildPublicCustomerSignOffView(nextCustomerSignOff),
        persistence: saveResult.persistence
      });
      return;
    }

    writeJson(response, 200, {
      estimate: buildPublicCustomerEstimate(saveResult.job),
      customerSignOff: buildPublicCustomerSignOffView(saveResult.job.customerSignOff),
      persistence: saveResult.persistence
    });
  }

  return {
    parsePublicCustomerSignOffRoute,
    createCustomerSignOffIssue,
    createCustomerSignOffRecord,
    normalizeCustomerSignOff,
    buildPublicCustomerEstimate,
    buildPublicCustomerSignOffView,
    isCustomerSignOffExpired,
    handlePublicCustomerSignOffLookupRequest,
    handlePublicCustomerSignOffApprovalRequest
  };
}
