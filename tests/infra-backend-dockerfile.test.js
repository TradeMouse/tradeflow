import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const dockerfilePath = fileURLToPath(new URL("../apps/backend/Dockerfile", import.meta.url));
const entrypointPath = fileURLToPath(new URL("../apps/backend/docker-entrypoint.sh", import.meta.url));

test("backend Dockerfile drops root via entrypoint and declares a container-level HEALTHCHECK (L7)", async () => {
  const contents = await readFile(dockerfilePath, "utf8");

  // Remain root at image start so the entrypoint can chown the host-mounted
  // data volume, then drop to the unprivileged `node` user with su-exec.
  // A static `USER node` before ENTRYPOINT would prevent that repair and
  // recreate the production file_write_failed /health/ready 503 failure mode.
  assert.doesNotMatch(
    contents,
    /^USER\s+node\s*$/m,
    "image must not set USER node before entrypoint; entrypoint needs root to chown the data volume"
  );
  assert.match(
    contents,
    /apk add --no-cache su-exec/,
    "image must install su-exec so the entrypoint can drop privileges"
  );
  assert.match(
    contents,
    /^ENTRYPOINT\s+\[\"tradeflow-entrypoint\.sh\"\]/m,
    "image must use tradeflow-entrypoint.sh so volume ownership is repaired before npm start"
  );

  const entrypointLineIndex = contents.search(/^ENTRYPOINT\s+\[\"tradeflow-entrypoint\.sh\"\]/m);
  const cmdLineIndex = contents.search(/^CMD\s+\[/m);
  assert.ok(
    entrypointLineIndex >= 0 && cmdLineIndex > entrypointLineIndex,
    "ENTRYPOINT must appear before the final CMD"
  );

  assert.match(
    contents,
    /^HEALTHCHECK\s/m,
    "image must declare its own HEALTHCHECK so `docker run` without the compose file still gets liveness/readiness signal"
  );
  assert.match(contents, /\/health\/ready/, "HEALTHCHECK should probe the readiness endpoint, not just liveness");
  for (const page of ["signoff.html", "sms-consent.html", "pricing.html", "signup.html", "join.html", "onboard.html"]) {
    assert.match(
      contents,
      new RegExp(`COPY apps/web/${page} \\./apps/web/${page}`),
      `image must copy ${page} so the API host can serve it`
    );
  }
});

test("backend docker entrypoint chowns persistence paths then drops to node", async () => {
  const contents = await readFile(entrypointPath, "utf8");

  assert.match(contents, /su-exec node:node/, "entrypoint must drop to node:node before exec");
  assert.match(contents, /chown -R node:node/, "entrypoint must repair ownership for the node user");
  assert.match(contents, /TRADEFLOW_BACKEND_DATA_FILE/, "entrypoint must honor the configured data file path");
  assert.match(contents, /TRADEFLOW_BACKEND_STORAGE_LOG_FILE|wal\.jsonl/, "entrypoint must cover the WAL path");
  assert.match(contents, /TRADEFLOW_BACKEND_SMS_CONSENT_FILE|sms-consents/, "entrypoint must cover the consent registry path");
  assert.match(contents, /TRADEFLOW_AUTH_SESSION_FILE|sessions\.json/, "entrypoint must cover the durable session file");
  assert.match(contents, /TRADEFLOW_BACKEND_MEDIA_DIR|\/media/, "entrypoint must cover the media directory");
  assert.match(contents, /id -u.*=.*0/, "entrypoint must only chown when running as root");
});
