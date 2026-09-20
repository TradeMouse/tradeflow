import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDirectory, "..");
const privacyHtml = readFileSync(path.join(repoRoot, "apps/web/privacy.html"), "utf8");
const cnameHost = readFileSync(path.join(repoRoot, "apps/web/CNAME"), "utf8").trim();

test("privacy policy page is structurally valid and includes the compliant SMS disclosures", () => {
  const doctypeMatches = privacyHtml.match(/<!doctype html>/gi) || [];

  assert.equal(doctypeMatches.length, 1);
  assert.match(
    privacyHtml,
    /We do not share, sell, or otherwise provide your mobile phone number or messaging consent information to any third parties or affiliates for marketing or promotional purposes\./
  );
  assert.match(privacyHtml, /The public SMS consent page is the opt-in surface for TradeFlow text updates\./);
  assert.match(privacyHtml, /Text messaging is optional\./);
  assert.match(
    privacyHtml,
    /Consent to receive texts is not required as a condition of purchase, receiving an estimate, completing a transaction, or obtaining service\./
  );
  assert.match(privacyHtml, /Message frequency varies based on active jobs, scheduling changes, estimates, approvals, and support needs\./);
  assert.match(privacyHtml, /Message and data rates may apply\./);
  assert.match(privacyHtml, /You can reply STOP to opt out or HELP for help\./);
  assert.match(privacyHtml, /href="\.\/sms-consent"/);
  assert.match(privacyHtml, /href="\.\/campaign-terms"/);
});

test("canonical/og:url tags on every published legal page point at the CNAME host, not GitHub Pages", () => {
  const pages = ["privacy.html", "sms-consent.html", "campaign-terms.html", "data-retention.html"];

  for (const page of pages) {
    const html = readFileSync(path.join(repoRoot, "apps/web", page), "utf8");
    const canonicalMatch = html.match(/<link rel="canonical" href="([^"]+)">/);
    const ogUrlMatch = html.match(/<meta property="og:url" content="([^"]+)">/);

    assert.ok(canonicalMatch, `${page} is missing a canonical link tag`);
    assert.ok(ogUrlMatch, `${page} is missing an og:url meta tag`);
    assert.equal(new URL(canonicalMatch[1]).host, cnameHost, `${page} canonical host should match CNAME`);
    assert.equal(new URL(ogUrlMatch[1]).host, cnameHost, `${page} og:url host should match CNAME`);
  }
});
