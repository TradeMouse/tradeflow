import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const staticRoot = join(root, "src");
const assetsRoot = join(root, "assets");
const envPort = typeof process !== "undefined" ? process.env.PORT : undefined;
const port = Number(envPort || 4173);
const host = "127.0.0.1";
const listenFd = Number.parseInt(String(process.env.TRADEFLOW_WEB_LISTEN_FD || "").trim(), 10);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp"
};

function securityHeaders(extra = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // Fonts: Google Fonts for public consent/sign-off (Sora + Source Sans 3).
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'; base-uri 'self'; form-action 'self'",
    ...extra
  };
}

function isUnsafeRelativePath(relativePath) {
  if (relativePath.startsWith("..") || relativePath === "" || relativePath.startsWith(".")) {
    return true;
  }

  return relativePath.split("/").some((segment) => segment.startsWith("."));
}

function resolvePath(url) {
  const requested = new URL(url, `http://localhost:${port}`);
  const pathname = requested.pathname === "/" ? "/index.html" : requested.pathname.replace(/\/+$/, "") || "/";
  const documentFile = resolveDocumentFile(pathname);

  if (documentFile) {
    return join(root, documentFile);
  }

  if (pathname.startsWith("/src/")) {
    const normalizedPath = normalize(pathname).replace(/^\/+/, "");
    const candidate = join(root, normalizedPath);
    const relativePath = relative(staticRoot, candidate).replaceAll("\\", "/");

    if (isUnsafeRelativePath(relativePath)) {
      throw new Error("Not found");
    }

    return candidate;
  }

  // Brand logos and other public static assets (GitHub Pages serves these
  // directly from apps/web; the local demo server must too).
  if (pathname.startsWith("/assets/")) {
    const normalizedPath = normalize(pathname).replace(/^\/+/, "");
    const candidate = join(root, normalizedPath);
    const relativePath = relative(assetsRoot, candidate).replaceAll("\\", "/");

    if (isUnsafeRelativePath(relativePath)) {
      throw new Error("Not found");
    }

    return candidate;
  }

  throw new Error("Not found");
}

function resolveDocumentFile(pathname) {
  switch (pathname) {
    case "/index.html":
      return "index.html";
    case "/ad-maker.html":
      return "ad-maker.html";
    case "/privacy":
    case "/privacy.html":
      return "privacy.html";
    case "/campaign-terms":
    case "/campaign-terms.html":
      return "campaign-terms.html";
    case "/data-retention":
    case "/data-retention.html":
      return "data-retention.html";
    case "/sms-consent":
    case "/sms-consent.html":
      return "sms-consent.html";
    case "/signoff":
    case "/signoff.html":
    case "/customer-signoff":
    case "/customer-signoff.html":
      return "signoff.html";
    case "/signup":
    case "/signup.html":
      return "signup.html";
    case "/join":
    case "/join.html":
      return "join.html";
    case "/onboard":
    case "/onboard.html":
      return "onboard.html";
    case "/pricing":
    case "/pricing.html":
      return "pricing.html";
    default:
      return null;
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const maxSize = 80 * 1024 * 1024;

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxSize) {
        reject(new Error("Request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function isLoopbackRequest(request) {
  const remote = request.socket?.remoteAddress || "";
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

function sanitizeFilename(rawName) {
  const fallback = "tradeflow-ad";
  const normalized = String(rawName || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || fallback;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://localhost:${port}`);

    if (url.pathname === "/api/sms-consents/public" && request.method === "GET") {
      // The consent page's bootstrap flow (no ?token in the URL) mints a
      // session by GETing {api}/public before it can ever submit anything.
      // This route used to be missing entirely -- the request 404'd through
      // the static-file fallback, so the compliance-critical consent page
      // had no working local path on the bundled demo server at all.
      const token = `demo-public-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      response.writeHead(200, securityHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }));
      response.end(JSON.stringify({
        ok: true,
        token,
        smsConsent: {
          status: "requested"
        }
      }));
      return;
    }

    if (url.pathname === "/api/sms-consents" && request.method === "GET") {
      response.writeHead(200, securityHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }));
      response.end(JSON.stringify({
        ok: true,
        smsConsent: {
          status: "requested"
        }
      }));
      return;
    }

    if (url.pathname === "/api/sms-consents" && request.method === "POST") {
      const contentType = String(request.headers["content-type"] || "").toLowerCase();
      const bodyBuffer = await readBody(request);
      const bodyText = bodyBuffer.toString("utf8");
      const submittedAt = new Date().toISOString();
      let payload = {};

      if (contentType.includes("application/json")) {
        try {
          payload = bodyText ? JSON.parse(bodyText) : {};
        } catch {
          response.writeHead(400, securityHeaders({
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store"
          }));
          response.end(JSON.stringify({ ok: false, error: "Invalid JSON body." }));
          return;
        }
      } else if (contentType.includes("application/x-www-form-urlencoded")) {
        payload = Object.fromEntries(new URLSearchParams(bodyText));
      }

      const name = String(payload.name || "").trim();
      const mobile = String(payload.mobile || payload.phone || payload.mobileNumber || "").trim();
      const reference = String(payload.reference || payload.jobReference || payload.job || "").trim();
      const consent = String(payload.consent || "").toLowerCase();

      if (!mobile || consent !== "true") {
        response.writeHead(400, securityHeaders({
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store"
        }));
        response.end(JSON.stringify({
          ok: false,
          error: "Mobile number and consent are required."
        }));
        return;
      }

      response.writeHead(200, securityHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }));
      response.end(JSON.stringify({
        ok: true,
        consentRecorded: true,
        delivery: {
          status: "sent"
        },
        smsConsent: {
          status: "approved",
          requestedAt: submittedAt,
          approvedAt: submittedAt,
          updatedAt: submittedAt,
          approvedByName: name,
          approvalNote: "",
          requestedPhone: mobile
        },
        page: "sms-consent",
        submittedAt,
        name,
        mobile,
        reference
      }));
      return;
    }

    if (request.method === "POST" && url.pathname === "/save-video") {
      if (!isLoopbackRequest(request)) {
        response.writeHead(403, securityHeaders({ "Content-Type": "application/json; charset=utf-8" }));
        response.end(JSON.stringify({ error: "Forbidden" }));
        return;
      }

      const contentType = request.headers["content-type"] || "video/webm";
      const extension = contentType.includes("mp4") ? "mp4" : "webm";
      const filenameBase = sanitizeFilename(url.searchParams.get("filename"));
      const outputDirectory = join(root, "output");
      const outputPath = join(outputDirectory, `${filenameBase}.${extension}`);
      const videoBuffer = await readBody(request);

      await mkdir(outputDirectory, { recursive: true });
      await writeFile(outputPath, videoBuffer);

      response.writeHead(200, securityHeaders({ "Content-Type": "application/json; charset=utf-8" }));
      response.end(JSON.stringify({
        saved: true,
        outputFile: `${filenameBase}.${extension}`,
        bytes: videoBuffer.length,
        contentType
      }));
      return;
    }

    const filePath = resolvePath(request.url || "/");
    const content = await readFile(filePath);
    response.writeHead(200, securityHeaders({
      "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store"
    }));
    response.end(content);
  } catch (error) {
    const statusCode = error.message === "Request body too large" ? 413 : 404;
    response.writeHead(statusCode, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end(statusCode === 413 ? "Payload too large" : "Not found");
  }
});

function onListening() {
  console.log(`tradeflow demo running at http://${host}:${port}`);
}

if (Number.isInteger(listenFd) && listenFd >= 0) {
  server.listen({ fd: listenFd }, onListening);
} else {
  server.listen(port, host, onListening);
}
