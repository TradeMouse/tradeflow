import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const METRICS = Object.freeze([
  { key: "sendSuccessRate", better: "higher" },
  { key: "transcriptionFallbackRate", better: "lower" },
  { key: "transcriptionFailureRate", better: "lower" },
  { key: "extractionFailureRate", better: "lower" },
  { key: "http5xxRate", better: "lower" }
]);
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDirectory, "../../..");
const defaultTrendDirectory = resolve(repoRoot, "tmp/reliability-reports");

const config = resolveConfig(process.env);
if (config.errors.length > 0) {
  printConfigErrors(config.errors);
  process.exitCode = 1;
  process.exit();
}

// Insufficient data (no history yet, an unreadable/unparseable report, or a
// report missing KPI values) previously always exited 0, even when the
// operator explicitly set FAIL_ON_REGRESSION=true to enforce this check.
// "We couldn't determine whether a regression occurred" is not the same as
// "no regression occurred" -- when enforcement was explicitly requested,
// failing to determine the answer must fail closed, the same way the
// reliability gate treats missing metrics data as a failure rather than a
// pass.
function exitWithInsufficientData(reason, { latestPath = "", previousPath = "" } = {}) {
  printInsufficientDataSummary({
    reason,
    latestPath,
    previousPath,
    tolerancePercent: config.regressionTolerancePercent
  });
  process.exitCode = config.failOnRegression ? 1 : 0;
  process.exit();
}

const resolvedFiles = await resolveReportFiles(config);
if (!resolvedFiles.ok) {
  exitWithInsufficientData(resolvedFiles.reason, {
    latestPath: resolvedFiles.latestPath || "",
    previousPath: resolvedFiles.previousPath || ""
  });
}

const latestReport = await loadReport(resolvedFiles.latestPath);
const previousReport = await loadReport(resolvedFiles.previousPath);

if (!latestReport.ok || !previousReport.ok) {
  exitWithInsufficientData(
    [
      latestReport.ok ? "" : `latest report error: ${latestReport.error}`,
      previousReport.ok ? "" : `previous report error: ${previousReport.error}`
    ].filter(Boolean).join("; "),
    { latestPath: resolvedFiles.latestPath, previousPath: resolvedFiles.previousPath }
  );
}

const latestKpis = extractKpis(latestReport.value);
const previousKpis = extractKpis(previousReport.value);

if (!latestKpis.ok || !previousKpis.ok) {
  exitWithInsufficientData(
    [
      latestKpis.ok ? "" : `latest report missing KPI values: ${latestKpis.missing.join(", ")}`,
      previousKpis.ok ? "" : `previous report missing KPI values: ${previousKpis.missing.join(", ")}`
    ].filter(Boolean).join("; "),
    { latestPath: resolvedFiles.latestPath, previousPath: resolvedFiles.previousPath }
  );
}

const deltas = computeDeltas(previousKpis.values, latestKpis.values);
const status = classifyStatus(deltas, config.regressionTolerancePercent);

printTrendSummary({
  status,
  latestPath: resolvedFiles.latestPath,
  previousPath: resolvedFiles.previousPath,
  tolerancePercent: config.regressionTolerancePercent,
  deltas
});

if (config.failOnRegression && (status === "REGRESSION" || status === "INSUFFICIENT_DATA")) {
  process.exitCode = 1;
}

function resolveConfig(env) {
  const errors = [];
  const trendDirectory = resolvePathFromRepo(
    sanitizeString(env.TRADEFLOW_METRICS_TREND_DIR, 4096) || defaultTrendDirectory
  );
  const latestFile = resolvePathFromRepo(sanitizeString(env.TRADEFLOW_METRICS_TREND_LATEST_FILE, 4096));
  const previousFile = resolvePathFromRepo(sanitizeString(env.TRADEFLOW_METRICS_TREND_PREVIOUS_FILE, 4096));
  const regressionTolerance = parseNonNegativeNumberEnv({
    rawValue: env.TRADEFLOW_METRICS_TREND_REGRESSION_TOLERANCE_PERCENT,
    fallback: 0.25,
    label: "TRADEFLOW_METRICS_TREND_REGRESSION_TOLERANCE_PERCENT"
  });
  if (!regressionTolerance.ok) {
    errors.push(regressionTolerance.error);
  }

  return {
    errors,
    trendDirectory,
    latestFile,
    previousFile,
    regressionTolerancePercent: regressionTolerance.value,
    failOnRegression: parseBooleanEnv(env.TRADEFLOW_METRICS_TREND_FAIL_ON_REGRESSION, false)
  };
}

async function resolveReportFiles(config) {
  if (config.latestFile && config.previousFile) {
    if (config.latestFile === config.previousFile) {
      return {
        ok: false,
        reason: "latest and previous report paths resolve to the same file",
        latestPath: config.latestFile,
        previousPath: config.previousFile
      };
    }

    return {
      ok: true,
      latestPath: config.latestFile,
      previousPath: config.previousFile
    };
  }

  const discoveredFiles = await discoverJsonFiles(config.trendDirectory);
  if (!discoveredFiles.ok) {
    return {
      ok: false,
      reason: discoveredFiles.error,
      latestPath: config.latestFile || "",
      previousPath: config.previousFile || ""
    };
  }

  const latestPath = config.latestFile || discoveredFiles.files[0] || "";
  const previousPath = config.previousFile
    || discoveredFiles.files.find((filePath) => filePath !== latestPath)
    || "";

  if (!latestPath || !previousPath) {
    return {
      ok: false,
      reason: "at least two report files are required to compare trend",
      latestPath,
      previousPath
    };
  }

  if (latestPath === previousPath) {
    return {
      ok: false,
      reason: "latest and previous report paths resolve to the same file",
      latestPath,
      previousPath
    };
  }

  return {
    ok: true,
    latestPath,
    previousPath
  };
}

async function discoverJsonFiles(directoryPath) {
  let entries;
  try {
    entries = await readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    return {
      ok: false,
      files: [],
      error: `unable to read trend directory '${directoryPath}': ${error?.message || "unknown error"}`
    };
  }

  const files = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".json"))
    .map((entry) => resolve(directoryPath, entry.name))
    .sort((left, right) => basename(right).localeCompare(basename(left)));

  return {
    ok: true,
    files
  };
}

async function loadReport(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    return {
      ok: false,
      error: `unable to read '${filePath}': ${error?.message || "unknown error"}`
    };
  }

  try {
    return {
      ok: true,
      value: JSON.parse(raw)
    };
  } catch (error) {
    return {
      ok: false,
      error: `unable to parse JSON '${filePath}': ${error?.message || "unknown error"}`
    };
  }
}

function extractKpis(report) {
  const values = {};
  const missing = [];

  for (const metric of METRICS) {
    const value = Number(report?.kpis?.[metric.key]);
    if (!Number.isFinite(value)) {
      values[metric.key] = null;
      missing.push(metric.key);
      continue;
    }
    values[metric.key] = value;
  }

  return {
    ok: missing.length === 0,
    values,
    missing
  };
}

function computeDeltas(previousKpis, latestKpis) {
  const deltas = {};
  for (const metric of METRICS) {
    const previousValue = previousKpis[metric.key];
    const latestValue = latestKpis[metric.key];
    if (!Number.isFinite(previousValue) || !Number.isFinite(latestValue)) {
      deltas[metric.key] = null;
      continue;
    }
    deltas[metric.key] = Number(latestValue) - Number(previousValue);
  }
  return deltas;
}

function classifyStatus(deltas, tolerancePercent) {
  let regression = false;
  let improvement = false;

  for (const metric of METRICS) {
    const delta = deltas[metric.key];
    if (!Number.isFinite(delta)) {
      return "INSUFFICIENT_DATA";
    }

    if (metric.better === "higher") {
      if (delta < -tolerancePercent) {
        regression = true;
      } else if (delta > tolerancePercent) {
        improvement = true;
      }
      continue;
    }

    if (delta > tolerancePercent) {
      regression = true;
    } else if (delta < -tolerancePercent) {
      improvement = true;
    }
  }

  if (regression) {
    return "REGRESSION";
  }
  if (improvement) {
    return "IMPROVED";
  }
  return "STEADY";
}

function printTrendSummary({ status, latestPath, previousPath, tolerancePercent, deltas }) {
  console.log("Tradeflow Reliability Metrics Trend");
  console.log("----------------------------------");
  console.log(`Latest report: ${latestPath}`);
  console.log(`Previous report: ${previousPath}`);
  console.log(`Regression tolerance: ${formatPercent(tolerancePercent)}`);
  console.log(`Status: ${status}`);
  console.log("Deltas (latest - previous):");
  for (const metric of METRICS) {
    console.log(`- ${metric.key}: ${formatSignedDelta(deltas[metric.key])}`);
  }
}

function printInsufficientDataSummary({ reason, latestPath, previousPath, tolerancePercent }) {
  console.log("Tradeflow Reliability Metrics Trend");
  console.log("----------------------------------");
  console.log(`Latest report: ${latestPath || "n/a"}`);
  console.log(`Previous report: ${previousPath || "n/a"}`);
  console.log(`Regression tolerance: ${formatPercent(tolerancePercent)}`);
  console.log("Status: INSUFFICIENT_DATA");
  if (reason) {
    console.log(`Reason: ${reason}`);
  }
  console.log("Deltas (latest - previous):");
  for (const metric of METRICS) {
    console.log(`- ${metric.key}: n/a`);
  }
}

function parseNonNegativeNumberEnv({ rawValue, fallback, label }) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return {
      ok: true,
      value: fallback
    };
  }

  const parsed = Number(rawValue.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    return {
      ok: false,
      value: fallback,
      error: `${label} must be a non-negative number. Received '${rawValue}'.`
    };
  }

  return {
    ok: true,
    value: parsed
  };
}

function parseBooleanEnv(rawValue, fallback) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return fallback;
  }

  const normalized = rawValue.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return fallback;
}

function resolvePathFromRepo(rawValue) {
  const sanitized = sanitizeString(rawValue, 4096);
  if (!sanitized) {
    return "";
  }
  return resolve(repoRoot, sanitized);
}

function sanitizeString(value, maxLength) {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.slice(0, maxLength);
}

function formatSignedDelta(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)} pp`;
}

function formatPercent(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }
  return `${value.toFixed(2)}%`;
}

function printConfigErrors(errors) {
  console.error("[FAIL] Invalid reliability trend configuration");
  for (const error of errors) {
    console.error(`  - ${error}`);
  }
}
