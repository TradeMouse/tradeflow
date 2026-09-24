import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const caddyfilePath = fileURLToPath(new URL("../deploy/vps-caddy/Caddyfile", import.meta.url));

test("Caddyfile sets security headers and request body cap (C-20)", async () => {
  const contents = await readFile(caddyfilePath, "utf8");

  assert.match(contents, /X-Content-Type-Options\s+"nosniff"/);
  assert.match(contents, /X-Frame-Options\s+"DENY"/);
  assert.match(contents, /request_body\s*\{[\s\S]*max_size\s+80MB/);
  assert.doesNotMatch(
    contents,
    /^\s*rate_limit\b/m,
    "stock caddy:2-alpine has no built-in rate_limit; do not pretend it does"
  );
});
