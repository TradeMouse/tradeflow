import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();

const EXCLUDED_DIRS = new Set([
  ".git",
  ".github",
  "node_modules",
  "tmp",
  "tools",
  ".android",
  "apps/backend/data",
]);

const TARGET_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".json",
  ".yml",
  ".yaml",
]);

const issues = [];

function isExcluded(relativePath) {
  const normalized = relativePath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.includes("node_modules") || segments.includes(".git") || segments.includes(".android")) {
    return true;
  }
  return Array.from(EXCLUDED_DIRS).some((entry) => normalized === entry || normalized.startsWith(`${entry}/`));
}

function walk(relativeDir = "") {
  const absoluteDir = path.join(ROOT, relativeDir);
  const entries = readdirSync(absoluteDir);

  for (const entry of entries) {
    const nextRelative = relativeDir ? path.join(relativeDir, entry) : entry;
    if (isExcluded(nextRelative)) {
      continue;
    }

    const absolutePath = path.join(ROOT, nextRelative);
    const stats = statSync(absolutePath);
    if (stats.isDirectory()) {
      walk(nextRelative);
      continue;
    }

    if (!stats.isFile()) {
      continue;
    }

    const extension = path.extname(nextRelative).toLowerCase();
    if (!TARGET_EXTENSIONS.has(extension)) {
      continue;
    }

    validateFile(nextRelative, absolutePath);
  }
}

function validateFile(relativePath, absolutePath) {
  const content = readFileSync(absolutePath, "utf8");
  const lines = content.split("\n");

  lines.forEach((line, index) => {
    if (/[ \t]+$/.test(line)) {
      issues.push(`${relativePath}:${index + 1} trailing whitespace`);
    }
    if (line.includes("\t")) {
      issues.push(`${relativePath}:${index + 1} tab character`);
    }
  });

  if (content.length > 0 && !content.endsWith("\n")) {
    issues.push(`${relativePath}: missing final newline`);
  }
}

walk();

if (issues.length > 0) {
  console.error("Text lint failed:");
  for (const issue of issues) {
    console.error(`- ${issue}`);
  }
  process.exit(1);
}

console.log("Text lint passed.");
