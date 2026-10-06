import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readWeb(relativePath) {
  return readFileSync(path.join(repoRoot, "apps/web", relativePath), "utf8");
}

test("public pages share Blueprint Forge tokens and letter chrome", () => {
  const tokens = readWeb("src/public-tokens.css");
  const letter = readWeb("src/public-letter.css");
  const consentCss = readWeb("src/sms-consent.css");
  const signoffCss = readWeb("src/signoff.css");

  assert.match(tokens, /--accent:\s*#1f5c8b/i);
  assert.match(tokens, /--font-display:\s*"Sora"/);
  assert.match(tokens, /--motion-approve-success-ms:\s*420ms/);
  assert.match(letter, /@import\s+"\.\/public-tokens\.css"/);
  assert.match(letter, /\.brand-lockup__name/);
  assert.match(letter, /success-mark-pop/);
  assert.match(letter, /var\(--motion-approve-success-ms\)/);
  assert.match(consentCss, /@import\s+"\.\/public-letter\.css"/);
  assert.match(signoffCss, /@import\s+"\.\/public-letter\.css"/);
  assert.doesNotMatch(consentCss, /#0f766e|#e8c067|Inter/);
  assert.doesNotMatch(signoffCss, /#0f766e|#e8c067|Inter/);
});

test("SMS consent HTML is a branded letter with equal-weight decline path", () => {
  const html = readWeb("sms-consent.html");

  assert.match(html, /assets\/brand\/tradeflow-mark\.svg/);
  assert.match(html, /brand-lockup__name/);
  assert.match(html, /Approve texts for this job/);
  assert.match(html, /decline-path__title/);
  assert.match(html, /Prefer not to text\?/);
  assert.match(html, /family=Sora/);
  assert.match(html, /Source\+Sans\+3/);
  assert.match(html, /success-enter|success-mark/);
  assert.match(html, /href="src\/sms-consent\.css"/);
  assert.doesNotMatch(html, /Public SMS consent/);
  assert.doesNotMatch(html, /styles\.css/);
});

test("estimate sign-off HTML is a branded letter with approve-success motion hooks", () => {
  const html = readWeb("signoff.html");
  const letter = readWeb("src/public-letter.css");

  assert.match(html, /assets\/brand\/tradeflow-mark\.svg/);
  assert.match(html, /id="orgName"/);
  assert.match(html, /Estimate from your contractor/);
  assert.match(html, /state--loading/);
  assert.match(html, /success-mark/);
  assert.match(html, /Your contractor has been notified/);
  assert.match(html, /href="src\/signoff\.css"/);
  assert.match(letter, /\.success-enter/);
  assert.match(letter, /success-mark-pop/);
  assert.doesNotMatch(html, /styles\.css/);
});

test("legal trust pages are token-aligned and no longer use demo styles.css", () => {
  const legalCss = readWeb("src/public-legal.css");
  const pages = ["privacy.html", "campaign-terms.html", "data-retention.html"];

  assert.match(legalCss, /@import\s+"\.\/public-letter\.css"/);

  for (const page of pages) {
    const html = readWeb(page);
    assert.match(html, /href="src\/public-legal\.css"/, `${page} should load public-legal.css`);
    assert.match(html, /assets\/brand\/tradeflow-mark\.svg/, `${page} should show brand mark`);
    assert.match(html, /brand-lockup__name/, `${page} should show brand name`);
    assert.match(html, /family=Sora/, `${page} should load Sora`);
    assert.doesNotMatch(html, /href="src\/styles\.css"/, `${page} must not use demo styles.css`);
    assert.doesNotMatch(html, /class="eyebrow"/, `${page} should not use eyebrow-as-brand`);
  }
});

test("demo workspace remains on its own stylesheet (out of Phase 4 scope)", () => {
  const demo = readWeb("index.html");
  assert.match(demo, /href="src\/styles\.css"/);
  assert.doesNotMatch(demo, /public-legal\.css|public-letter\.css/);
});
