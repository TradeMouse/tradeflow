import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { decodeRouteParam } from "../utils/route-params.js";

export function createMediaApiRouteSupport({
  authenticate,
  resolveRequestOrg,
  readJsonBody,
  writeJson,
  mediaDirectory,
  mediaUploadByteLimit,
  sanitizeString,
  sanitizeOrgId,
  sanitizePositiveInteger,
  tokenMap,
  sessionStore
} = {}) {
  function parseMediaApiRoute(pathname) {
    if (pathname === "/api/media") {
      return { action: "upload" };
    }

    const match = /^\/api\/media\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (!match) {
      return null;
    }

    const orgId = sanitizeOrgId(decodeRouteParam(match[1]));
    const mediaFileName = sanitizeMediaFileName(decodeRouteParam(match[2]));
    if (!orgId || !mediaFileName) {
      return null;
    }

    return {
      action: "read",
      orgId,
      mediaFileName
    };
  }

  async function handleMediaRequest(request, response, { action, orgId, mediaFileName, requestOrigin } = {}) {
    if (action === "upload") {
      const auth = authenticate(request, tokenMap, sessionStore);
      if (!auth.ok) {
        writeJson(response, auth.status, { error: auth.error });
        return;
      }

      const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
      if (!orgResolution.ok) {
        writeJson(response, 403, { error: orgResolution.error });
        return;
      }

      await handleMediaUploadRequest(request, response, {
        orgId: orgResolution.orgId,
        requestOrigin
      });
      return;
    }

    if (action === "read") {
      const auth = authenticate(request, tokenMap, sessionStore);
      if (!auth.ok) {
        writeJson(response, auth.status, { error: auth.error });
        return;
      }

      const orgResolution = resolveRequestOrg(request, auth.principal.orgId);
      if (!orgResolution.ok) {
        writeJson(response, 403, { error: orgResolution.error });
        return;
      }

      if (orgId !== orgResolution.orgId) {
        writeJson(response, 403, { error: "Cross-org access denied for requested media path" });
        return;
      }

      await handleMediaReadRequest(response, {
        orgId: orgResolution.orgId,
        mediaFileName
      });
    }
  }

  async function purgeOrgMediaDirectory(orgId) {
    const normalizedOrgId = sanitizeOrgId(orgId);
    if (!normalizedOrgId) {
      return {
        ok: false,
        status: 422,
        error: "Org id is required for media purge",
        removedCount: 0
      };
    }

    const orgMediaDirectory = resolve(mediaDirectory, normalizedOrgId);
    if (!isWithinDirectory(orgMediaDirectory, mediaDirectory)) {
      return {
        ok: false,
        status: 500,
        error: "Media path resolution failed",
        removedCount: 0
      };
    }

    try {
      const entries = await readdir(orgMediaDirectory, { withFileTypes: true });
      const removedCount = entries.filter((entry) => entry.isFile()).length;
      await rm(orgMediaDirectory, { recursive: true, force: true });
      return {
        ok: true,
        removedCount,
        purged: removedCount > 0
      };
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        return {
          ok: true,
          removedCount: 0,
          purged: false
        };
      }

      return {
        ok: false,
        status: 503,
        error: "Media purge failed",
        removedCount: 0
      };
    }
  }

  async function handleMediaUploadRequest(request, response, { orgId, requestOrigin } = {}) {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      writeJson(response, 400, { error: error.message });
      return;
    }

    const parsedMedia = parseMediaUploadPayload(payload);
    if (!parsedMedia.ok) {
      writeJson(response, 422, { error: parsedMedia.error });
      return;
    }

    const now = new Date().toISOString();
    const mediaId = createMediaId();
    const mediaFileName = `${mediaId}.${parsedMedia.extension}`;
    const orgMediaDirectory = resolve(mediaDirectory, orgId);
    const mediaPath = resolve(orgMediaDirectory, mediaFileName);
    if (!isWithinDirectory(mediaPath, orgMediaDirectory)) {
      writeJson(response, 500, { error: "Media path resolution failed" });
      return;
    }

    try {
      await mkdir(orgMediaDirectory, { recursive: true });
      await writeFile(mediaPath, parsedMedia.content);
    } catch {
      writeJson(response, 503, { error: "Media upload persistence failed" });
      return;
    }

    const mediaUrl = `${sanitizeString(requestOrigin, 2_000) || "http://localhost"}/api/media/${encodeURIComponent(orgId)}/${encodeURIComponent(mediaFileName)}`;

    writeJson(response, 200, {
      media: {
        id: mediaId,
        orgId,
        url: mediaUrl,
        mimeType: parsedMedia.mimeType,
        fileName: parsedMedia.fileName,
        bytes: parsedMedia.content.length,
        width: parsedMedia.width,
        height: parsedMedia.height,
        createdAt: now
      }
    });
  }

  async function handleMediaReadRequest(response, { orgId, mediaFileName } = {}) {
    const mediaPath = resolve(mediaDirectory, orgId, mediaFileName);
    const orgMediaDirectory = resolve(mediaDirectory, orgId);
    if (!isWithinDirectory(mediaPath, orgMediaDirectory)) {
      writeJson(response, 404, { error: "Media not found" });
      return;
    }

    let content;
    try {
      content = await readFile(mediaPath);
    } catch {
      writeJson(response, 404, { error: "Media not found" });
      return;
    }

    response.writeHead(200, {
      "Content-Type": mediaMimeTypeFromFileName(mediaFileName),
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff"
    });
    response.end(content);
  }

  function parseMediaUploadPayload(payload) {
    if (!payload || typeof payload !== "object") {
      return {
        ok: false,
        error: "Media upload requires a JSON payload"
      };
    }

    const base64Input = sanitizeString(payload.imageBase64, 20_000_000);
    if (!base64Input) {
      return {
        ok: false,
        error: "Media upload requires imageBase64"
      };
    }

    const extracted = extractBase64Payload(base64Input);
    if (!extracted.base64) {
      return {
        ok: false,
        error: "Media upload imageBase64 must be valid base64 content"
      };
    }

    const mimeType = resolveMediaMimeType(payload.mimeType, extracted.mimeTypeFromDataUrl);
    if (!mimeType) {
      return {
        ok: false,
        error: "Media upload mimeType is unsupported"
      };
    }

    const extension = mediaExtensionForMimeType(mimeType);
    if (!extension) {
      return {
        ok: false,
        error: "Media upload mimeType is unsupported"
      };
    }

    let content;
    try {
      content = Buffer.from(extracted.base64, "base64");
    } catch {
      return {
        ok: false,
        error: "Media upload imageBase64 could not be decoded"
      };
    }

    if (!Buffer.isBuffer(content) || content.length === 0) {
      return {
        ok: false,
        error: "Media upload imageBase64 did not decode to file content"
      };
    }

    if (!matchesMediaMagicBytes(content, mimeType)) {
      return {
        ok: false,
        error: "Media upload content does not match the declared mimeType"
      };
    }

    const maxUploadSize = sanitizePositiveInteger(mediaUploadByteLimit) || 8_000_000;
    if (content.length > maxUploadSize) {
      return {
        ok: false,
        error: `Media upload exceeds byte limit (${maxUploadSize})`
      };
    }

    return {
      ok: true,
      mimeType,
      extension,
      fileName: sanitizeMediaOriginalFileName(payload.fileName, extension),
      width: sanitizePositiveInteger(payload.width),
      height: sanitizePositiveInteger(payload.height),
      content
    };
  }

  function extractBase64Payload(value) {
    const trimmed = sanitizeString(value, 20_000_000);
    if (!trimmed) {
      return {
        base64: null,
        mimeTypeFromDataUrl: null
      };
    }

    const dataUrlMatch = /^data:([a-z0-9./+-]+);base64,(.+)$/i.exec(trimmed);
    const raw = dataUrlMatch ? dataUrlMatch[2] : trimmed;
    const base64 = raw.replace(/\s+/g, "");
    if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      return {
        base64: null,
        mimeTypeFromDataUrl: null
      };
    }

    return {
      base64,
      mimeTypeFromDataUrl: dataUrlMatch ? sanitizeString(dataUrlMatch[1], 128) : null
    };
  }

  function resolveMediaMimeType(payloadMimeType, dataUrlMimeType) {
    const candidate = sanitizeString(payloadMimeType, 128) || sanitizeString(dataUrlMimeType, 128);
    if (!candidate) {
      return null;
    }

    const normalized = candidate.toLowerCase();
    if (normalized === "image/jpg") {
      return "image/jpeg";
    }

    return mediaExtensionForMimeType(normalized) ? normalized : null;
  }

  function matchesMediaMagicBytes(content, mimeType) {
    // MIME-only validation trusts a client-declared string; check the actual file
    // signature too so an uploaded payload can't masquerade as a different image
    // type than its bytes represent.
    if (!Buffer.isBuffer(content)) {
      return false;
    }

    switch (mimeType) {
      case "image/jpeg":
        return content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
      case "image/png":
        return (
          content.length >= 8
          && content[0] === 0x89
          && content[1] === 0x50
          && content[2] === 0x4e
          && content[3] === 0x47
          && content[4] === 0x0d
          && content[5] === 0x0a
          && content[6] === 0x1a
          && content[7] === 0x0a
        );
      case "image/webp":
        return (
          content.length >= 12
          && content.toString("ascii", 0, 4) === "RIFF"
          && content.toString("ascii", 8, 12) === "WEBP"
        );
      default:
        return false;
    }
  }

  function mediaExtensionForMimeType(mimeType) {
    switch (mimeType) {
      case "image/jpeg":
        return "jpg";
      case "image/png":
        return "png";
      case "image/webp":
        return "webp";
      default:
        return null;
    }
  }

  function mediaMimeTypeFromFileName(fileName) {
    const normalized = sanitizeMediaFileName(fileName);
    if (!normalized) {
      return "application/octet-stream";
    }

    if (normalized.endsWith(".jpg") || normalized.endsWith(".jpeg")) {
      return "image/jpeg";
    }
    if (normalized.endsWith(".png")) {
      return "image/png";
    }
    if (normalized.endsWith(".webp")) {
      return "image/webp";
    }
    return "application/octet-stream";
  }

  function sanitizeMediaOriginalFileName(value, extension) {
    const fallback = `upload-${Date.now()}.${extension}`;
    const raw = sanitizeString(value, 256);
    if (!raw) {
      return fallback;
    }

    const cleaned = raw
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^\.+/, "")
      .slice(0, 256);

    if (!cleaned) {
      return fallback;
    }

    if (cleaned.toLowerCase().endsWith(`.${extension}`)) {
      return cleaned;
    }

    return `${cleaned}.${extension}`;
  }

  function sanitizeMediaFileName(value) {
    const raw = sanitizeString(value, 256);
    if (!raw) {
      return null;
    }

    if (raw.includes("/") || raw.includes("\\") || raw.includes("..")) {
      return null;
    }

    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw)) {
      return null;
    }

    return raw;
  }

  function createMediaId() {
    return randomBytes(12).toString("hex");
  }

  function isWithinDirectory(targetPath, rootPath) {
    const normalizedTarget = resolve(targetPath).toLowerCase();
    const normalizedRoot = resolve(rootPath).toLowerCase();
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}${sep}`);
  }

  return {
    parseMediaApiRoute,
    handleMediaRequest,
    purgeOrgMediaDirectory
  };
}
