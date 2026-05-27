import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();

const TARGET_DIRS = [
  "apps/backend",
  "apps/web/src",
  "packages/core",
  "tests",
  "scripts/ci",
  "apps/mobile/src/api",
  "apps/mobile/src/ui",
];

const INCLUDE_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const files = [];

function walk(relativeDir) {
  const absoluteDir = path.join(ROOT, relativeDir);
  const entries = readdirSync(absoluteDir);

  for (const entry of entries) {
    const nextRelative = path.join(relativeDir, entry);
    const absolutePath = path.join(ROOT, nextRelative);
    const stats = lstatSync(absolutePath);

    if (stats.isSymbolicLink()) {
      continue;
    }

    if (stats.isDirectory()) {
      walk(nextRelative);
      continue;
    }

    if (!stats.isFile()) {
      continue;
    }

    const extension = path.extname(nextRelative).toLowerCase();
    if (INCLUDE_EXTENSIONS.has(extension)) {
      files.push(nextRelative);
    }
  }
}

for (const dir of TARGET_DIRS) {
  walk(dir);
}

const failures = [];

for (const file of files) {
  try {
    execFileSync(process.execPath, ["--check", file], {
      cwd: ROOT,
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (error) {
    const output = `${error.stdout || ""}${error.stderr || ""}`.trim();
    failures.push({ file, output });
  }
}

if (failures.length > 0) {
  console.error("Syntax check failed:");
  for (const failure of failures) {
    console.error(`\n--- ${failure.file} ---`);
    console.error(failure.output || "Unknown parse failure");
  }
  process.exit(1);
}

console.log(`Syntax check passed for ${files.length} files.`);
