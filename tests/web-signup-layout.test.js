import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(repoRoot, "apps/web");

const PAGES = [
  { file: "signup.html", shellWidth: 520 },
  { file: "join.html", shellWidth: 520 },
  { file: "onboard.html", shellWidth: 540 }
];

function readWeb(relativePath) {
  return readFileSync(path.join(webRoot, relativePath), "utf8");
}

function resolveImports(css, fromFile) {
  return css.replace(/@import\s+["']([^"']+)["'];/g, (_match, specifier) => {
    const imported = readFileSync(path.resolve(path.dirname(fromFile), specifier), "utf8");
    return resolveImports(imported, path.resolve(path.dirname(fromFile), specifier));
  });
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Pull `.shell` declarations in source order, including rules inside @media.
 * Later equal-specificity declarations win, which is the browser cascade for
 * these pages (linked letter CSS, then the page <style>).
 */
function shellDeclarations(css) {
  const declarations = [];
  const withoutComments = stripComments(css);
  const rulePattern = /([^{}@]+)\{([^{}]*)\}/g;
  let match = rulePattern.exec(withoutComments);
  while (match) {
    const selectors = match[1].split(",").map((selector) => selector.trim());
    if (selectors.some((selector) => selector === ".shell" || selector === "main.shell")) {
      const block = {};
      for (const part of match[2].split(";")) {
        const colon = part.indexOf(":");
        if (colon === -1) {
          continue;
        }
        const name = part.slice(0, colon).trim().toLowerCase();
        const value = part.slice(colon + 1).trim();
        if (name && value) {
          block[name] = value;
        }
      }
      declarations.push(block);
    }
    match = rulePattern.exec(withoutComments);
  }
  return declarations;
}

function cascadeShell(stylesheets) {
  const computed = {};
  for (const block of stylesheets.flatMap((css) => shellDeclarations(css))) {
    Object.assign(computed, block);
  }
  if (!computed.display) {
    computed.display = "block";
  }
  if (computed.display === "flex" && !computed["flex-direction"]) {
    computed["flex-direction"] = "row";
  }
  if (computed.display === "flex" && !computed["align-items"]) {
    computed["align-items"] = "stretch";
  }
  return computed;
}

function directElementChildren(html) {
  const mainMatch = html.match(/<main\s+class="shell"[^>]*>([\s\S]*?)<\/main>/);
  assert.ok(mainMatch, "page should render a main.shell");
  const inner = mainMatch[1]
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return walkElements(inner);
}

function walkElements(html) {
  const children = [];
  const tokenPattern = /<\/?([a-zA-Z][\w-]*)\b[^>]*\/?>/g;
  let depth = 0;
  let token = tokenPattern.exec(html);
  while (token) {
    const name = token[1].toLowerCase();
    const raw = token[0];
    const closing = raw.startsWith("</");
    const selfClosing = !closing && (raw.endsWith("/>") || ["img", "input", "br", "hr"].includes(name));
    if (!closing && depth === 0) {
      children.push(name);
    }
    if (!selfClosing) {
      depth += closing ? -1 : 1;
    }
    token = tokenPattern.exec(html);
  }
  return children;
}

/**
 * Box model for the shell's direct children. A row flex container lays them
 * out side by side; a column (or block) shell gives each child the full width.
 */
function layoutShellChildren(computed, childCount, viewportWidth) {
  const shellMax = Number.parseFloat(String(computed["max-width"] || computed.width || "520"));
  const shellWidth = Math.min(viewportWidth, Number.isFinite(shellMax) ? shellMax : viewportWidth);
  const display = computed.display;
  const direction = computed["flex-direction"] || "row";
  const stacks = display === "block"
    || display === "flow-root"
    || (display === "flex" && direction === "column")
    || (display === "grid" && !String(computed["grid-template-columns"] || "").includes(" "));
  const childWidth = stacks ? shellWidth : shellWidth / Math.max(childCount, 1);
  return {
    stacks,
    shellWidth,
    childWidth,
    boxes: Array.from({ length: childCount }, () => ({ width: childWidth }))
  };
}

function pageStyles(html) {
  const linked = [];
  const hrefPattern = /<link[^>]+href="([^"]+\.css)"/g;
  let href = hrefPattern.exec(html);
  while (href) {
    const file = path.join(webRoot, href[1]);
    linked.push(resolveImports(readFileSync(file, "utf8"), file));
    href = hrefPattern.exec(html);
  }
  const inline = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
  return [...linked, ...inline];
}

test("signup return page claims with the checkout session id and does not put the access code in the URL", () => {
  const html = readWeb("signup.html");
  assert.match(html, /checkout_session_id/);
  assert.match(html, /\/api\/billing\/signup\/claim/);
  assert.doesNotMatch(html, /accessCode=/);
});

for (const page of PAGES) {
  test(`${page.file} stacks main.shell children in a column at desktop and mobile widths`, () => {
    const html = readWeb(page.file);
    const computed = cascadeShell(pageStyles(html));
    const children = directElementChildren(html);

    assert.ok(children.length >= 3, `${page.file} shell should contain the heading, copy, and form`);
    assert.equal(computed.display, "flex");
    assert.equal(computed["flex-direction"], "column");
    assert.equal(computed["justify-content"], "flex-start");
    assert.equal(computed["align-items"], "stretch");

    for (const viewportWidth of [1280, 390]) {
      const layout = layoutShellChildren(computed, children.length, viewportWidth);
      assert.equal(layout.stacks, true, `${page.file} should stack at ${viewportWidth}px`);
      assert.equal(layout.shellWidth, Math.min(viewportWidth, page.shellWidth));
      assert.ok(layout.boxes.every((box) => box.width === layout.shellWidth));
    }
  });
}
