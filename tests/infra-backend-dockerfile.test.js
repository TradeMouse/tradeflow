import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const dockerfilePath = fileURLToPath(new URL("../apps/backend/Dockerfile", import.meta.url));

test("backend Dockerfile drops root and declares a container-level HEALTHCHECK (L7)", async () => {
  const contents = await readFile(dockerfilePath, "utf8");

  assert.match(
    contents,
    /^USER\s+node\s*$/m,
    "image must switch to the built-in unprivileged `node` user before CMD - production should not run as root"
  );

  const userLineIndex = contents.search(/^USER\s+node\s*$/m);
  const cmdLineIndex = contents.search(/^CMD\s+\[/m);
  assert.ok(userLineIndex >= 0 && cmdLineIndex > userLineIndex, "USER must appear before the final CMD");

  assert.match(
    contents,
    /^HEALTHCHECK\s/m,
    "image must declare its own HEALTHCHECK so `docker run` without the compose file still gets liveness/readiness signal"
  );
  assert.match(contents, /\/health\/ready/, "HEALTHCHECK should probe the readiness endpoint, not just liveness");
});
