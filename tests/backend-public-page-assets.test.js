import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inferRoutePattern } from "../apps/backend/src/observability.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("backend Dockerfile copies web brand assets for API-hosted pages", async () => {
  const dockerfile = await readFile(path.join(repoRoot, "apps/backend/Dockerfile"), "utf8");
  assert.match(
    dockerfile,
    /^\s*COPY apps\/web\/assets \.\/apps\/web\/assets\s*$/m,
    "expected Dockerfile to COPY apps/web/assets into the image"
  );
});

test("backend allowlists public-tokens.css and brand mark for consent/sign-off", async () => {
  const source = await readFile(path.join(repoRoot, "apps/backend/src/server.js"), "utf8");
  assert.match(source, /PUBLIC_PAGE_SHARED_ASSET_ROUTES/);
  assert.match(source, /"\/src\/public-tokens\.css"/);
  assert.match(source, /"\/src\/public-letter\.css"/);
  assert.match(source, /"\/assets\/brand\/tradeflow-mark\.svg"/);
  assert.match(source, /\.\.\.PUBLIC_PAGE_SHARED_ASSET_ROUTES/);
});

test("shared public brand asset paths are observable", () => {
  assert.equal(inferRoutePattern("GET", "/src/public-tokens.css"), "/public-page-assets");
  assert.equal(inferRoutePattern("GET", "/src/public-letter.css"), "/public-page-assets");
  assert.equal(inferRoutePattern("GET", "/assets/brand/tradeflow-mark.svg"), "/public-page-assets");
});
