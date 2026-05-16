import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { createProviderPipeline, ProviderRequestError } from "../src/provider-pipeline.js";

const DEFAULT_SAMPLE_SIZE = 20;
const DEFAULT_SUCCESS_RATE_TARGET = 0.95;
const DEFAULT_TRANSCRIBE_P95_TARGET_MS = 3_000;
const DEFAULT_EXTRACT_P95_TARGET_MS = 5_000;
const DEFAULT_AUDIO_MIME_TYPE = "audio/wav";
const DEFAULT_EXTRACT_TRANSCRIPT = "Replace leaking kitchen faucet cartridge and test shutoff valve operation.";

const nowIso = new Date().toISOString();
const config = resolveConfig(process.env);

if (config.errors.length > 0) {
  printConfigErrors(config.errors);
  process.exitCode = 1;
  process.exit();
}

let audioBuffer;
try {
  audioBuffer = await readFile(config.audioFilePath);
} catch (error) {
  console.error("[FAIL] Unable to read TRADEFLOW_PROVIDER_SLO_AUDIO_FILE");
  console.error(`  File: ${config.audioFilePath}`);
  console.error(`  Error: ${error?.message || "unknown error"}`);
  process.exitCode = 1;
  process.exit();
}

if (!audioBuffer || audioBuffer.length === 0) {
  console.error("[FAIL] Audio sample file is empty");
  console.error(`  File: ${config.audioFilePath}`);
  process.exitCode = 1;
  process.exit();
}

const audioBase64 = audioBuffer.toString("base64");
const pipeline = createProviderPipeline({ env: process.env, fetchImpl: globalThis.fetch });
const readiness = pipeline.getReadinessSnapshot();

printHeader({
  nowIso,
  config,
  readiness,
  audioBytes: audioBuffer.length
});

const transcribeProbe = await runTranscriptionProbe({
  pipeline,
  sampleSize: config.sampleSize,
  audioBase64,
  audioMimeType: config.audioMimeType,
  verbose: config.verbose
});

const extractProbe = await runExtractionProbe({
  pipeline,
  sampleSize: config.sampleSize,
  transcript: config.extractTranscript,
  verbose: config.verbose
});

const checks = buildChecks({
  config,
  readiness,
  transcribeProbe,
  extractProbe
});

const summary = printChecks(checks);
printProbeMetrics({ transcribeProbe, extractProbe });
printSummary({ summary, config });

if (summary.requiredFailed > 0) {
  process.exitCode = 1;
}

function resolveConfig(env) {
  const errors = [];

  const audioFilePath = sanitizeString(env.TRADEFLOW_PROVIDER_SLO_AUDIO_FILE, 4_096);
  if (!audioFilePath) {
    errors.push("Set TRADEFLOW_PROVIDER_SLO_AUDIO_FILE to a local speech-audio file path (wav/mp3/m4a/webm).");
  }

  const sampleSize = parsePositiveInteger(
    env.TRADEFLOW_PROVIDER_SLO_SAMPLE_SIZE,
    DEFAULT_SAMPLE_SIZE,
    { min: 1, max: 200 }
  );
  if (!sampleSize.ok) {
    errors.push(sampleSize.error);
  }

  const successRateTarget = parseRatio(
    env.TRADEFLOW_PROVIDER_SLO_SUCCESS_RATE_TARGET,
    DEFAULT_SUCCESS_RATE_TARGET
  );
  if (!successRateTarget.ok) {
    errors.push(successRateTarget.error);
  }

  const transcribeP95TargetMs = parsePositiveInteger(
    env.TRADEFLOW_PROVIDER_SLO_TRANSCRIBE_P95_MS,
    DEFAULT_TRANSCRIBE_P95_TARGET_MS,
    { min: 100, max: 120_000 }
  );
  if (!transcribeP95TargetMs.ok) {
    errors.push(transcribeP95TargetMs.error);
  }

  const extractP95TargetMs = parsePositiveInteger(
    env.TRADEFLOW_PROVIDER_SLO_EXTRACT_P95_MS,
    DEFAULT_EXTRACT_P95_TARGET_MS,
    { min: 100, max: 180_000 }
  );
  if (!extractP95TargetMs.ok) {
    errors.push(extractP95TargetMs.error);
  }

  const audioMimeTypeFromEnv = sanitizeString(env.TRADEFLOW_PROVIDER_SLO_AUDIO_MIME_TYPE, 128);
  const audioMimeType = audioMimeTypeFromEnv || inferMimeTypeFromPath(audioFilePath || "") || DEFAULT_AUDIO_MIME_TYPE;
  const extractTranscript =
    sanitizeString(env.TRADEFLOW_PROVIDER_SLO_TRANSCRIPT, 64_000) || DEFAULT_EXTRACT_TRANSCRIPT;
  const verbose = parseBooleanEnv(env.TRADEFLOW_PROVIDER_SLO_VERBOSE, false);

  return {
    errors,
    audioFilePath: audioFilePath || "",
    sampleSize: sampleSize.value,
    successRateTarget: successRateTarget.value,
    transcribeP95TargetMs: transcribeP95TargetMs.value,
    extractP95TargetMs: extractP95TargetMs.value,
    audioMimeType,
    extractTranscript,
    verbose
  };
}

async function runTranscriptionProbe({
  pipeline,
  sampleSize,
  audioBase64,
  audioMimeType,
  verbose
}) {
  const latenciesMs = [];
  const failures = new Map();
  let successCount = 0;

  for (let index = 0; index < sampleSize; index += 1) {
    const start = process.hrtime.bigint();
    try {
      const result = await pipeline.transcribe({
        audioBase64,
        mimeType: audioMimeType,
        orgId: "org-slo-probe"
      });
      const elapsedMs = durationMs(start);

      const providerPath = result?.meta?.source === "provider" && result?.meta?.usedFallback === false;
      const hasTranscript = typeof result?.transcript === "string" && result.transcript.length > 0;
      if (providerPath && hasTranscript) {
        successCount += 1;
        latenciesMs.push(elapsedMs);
        if (verbose) {
          console.log(`  transcribe sample ${index + 1}: ok (${formatMs(elapsedMs)})`);
        }
      } else {
        registerFailure(
          failures,
          sanitizeReason(result?.meta?.reason || "unexpected_transcription_output")
        );
        if (verbose) {
          console.log(`  transcribe sample ${index + 1}: fail (unexpected output)`);
        }
      }
    } catch (error) {
      registerFailure(failures, reasonFromError(error));
      if (verbose) {
        console.log(`  transcribe sample ${index + 1}: fail (${reasonFromError(error)})`);
      }
    }
  }

  const stats = computeStats(latenciesMs);
  return {
    sampleSize,
    successCount,
    successRate: sampleSize > 0 ? successCount / sampleSize : 0,
    latenciesMs,
    stats,
    failures
  };
}

async function runExtractionProbe({
  pipeline,
  sampleSize,
  transcript,
  verbose
}) {
  const latenciesMs = [];
  const failures = new Map();
  let successCount = 0;

  for (let index = 0; index < sampleSize; index += 1) {
    const start = process.hrtime.bigint();
    try {
      const result = await pipeline.extract({
        transcript,
        orgId: "org-slo-probe",
        job: buildProbeJob({ transcript, sampleIndex: index })
      });
      const elapsedMs = durationMs(start);

      const providerPath = result?.meta?.source === "provider" && result?.meta?.usedFallback === false;
      const hasLineItems =
        result?.extraction &&
        Array.isArray(result.extraction.lineItems) &&
        result.extraction.lineItems.length > 0;
      if (providerPath && hasLineItems) {
        successCount += 1;
        latenciesMs.push(elapsedMs);
        if (verbose) {
          console.log(`  extract sample ${index + 1}: ok (${formatMs(elapsedMs)})`);
        }
      } else {
        registerFailure(failures, sanitizeReason(result?.meta?.reason || "unexpected_extraction_output"));
        if (verbose) {
          console.log(`  extract sample ${index + 1}: fail (unexpected output)`);
        }
      }
    } catch (error) {
      registerFailure(failures, reasonFromError(error));
      if (verbose) {
        console.log(`  extract sample ${index + 1}: fail (${reasonFromError(error)})`);
      }
    }
  }

  const stats = computeStats(latenciesMs);
  return {
    sampleSize,
    successCount,
    successRate: sampleSize > 0 ? successCount / sampleSize : 0,
    latenciesMs,
    stats,
    failures
  };
}

function buildProbeJob({ transcript, sampleIndex }) {
  return {
    customer: {
      name: `Probe Customer ${sampleIndex + 1}`,
      phone: "555-0100",
      address: "123 Main St"
    },
    tradeType: "Plumbing",
    laborRate: 125,
    rawTranscript: transcript
  };
}

function buildChecks({
  config,
  readiness,
  transcribeProbe,
  extractProbe
}) {
  return [
    {
      label: "Provider strict mode is enabled for SLO probe",
      required: false,
      ok: readiness.strictMode,
      detail: `strictMode=${readiness.strictMode}`,
      remediation: [
        "Set TRADEFLOW_PROVIDER_STRICT_MODE=true so probe reflects fail-closed production behavior."
      ]
    },
    {
      label: "Transcription provider is configured",
      required: true,
      ok: readiness.transcription.configured,
      detail: `configured=${readiness.transcription.configured}`,
      remediation: [
        "Set TRADEFLOW_DEEPGRAM_API_KEY (or valid legacy transcription provider env vars)."
      ]
    },
    {
      label: "Extraction provider is configured",
      required: true,
      ok: readiness.extraction.configured,
      detail: `configured=${readiness.extraction.configured}`,
      remediation: [
        "Set TRADEFLOW_OPENAI_API_KEY (or valid legacy extraction provider env vars)."
      ]
    },
    {
      label: `Transcription success rate meets target (${toPercent(config.successRateTarget)})`,
      required: true,
      ok: transcribeProbe.successRate >= config.successRateTarget,
      detail: `${toPercent(transcribeProbe.successRate)} (${transcribeProbe.successCount}/${transcribeProbe.sampleSize})`,
      remediation: [
        "Inspect provider error reasons and retry with representative speech audio.",
        "Reduce rollout scope or disable strict mode until error causes are mitigated."
      ]
    },
    {
      label: `Extraction success rate meets target (${toPercent(config.successRateTarget)})`,
      required: true,
      ok: extractProbe.successRate >= config.successRateTarget,
      detail: `${toPercent(extractProbe.successRate)} (${extractProbe.successCount}/${extractProbe.sampleSize})`,
      remediation: [
        "Inspect provider error reasons and structured-output schema mismatches before cutover."
      ]
    },
    {
      label: `Transcription p95 latency <= ${config.transcribeP95TargetMs}ms`,
      required: true,
      ok: Boolean(transcribeProbe.stats) && transcribeProbe.stats.p95 <= config.transcribeP95TargetMs,
      detail: transcribeProbe.stats
        ? `p95=${formatMs(transcribeProbe.stats.p95)}`
        : "No successful transcription samples were recorded.",
      remediation: [
        "Increase timeout budget cautiously and investigate provider/network latency before rollout."
      ]
    },
    {
      label: `Extraction p95 latency <= ${config.extractP95TargetMs}ms`,
      required: true,
      ok: Boolean(extractProbe.stats) && extractProbe.stats.p95 <= config.extractP95TargetMs,
      detail: extractProbe.stats
        ? `p95=${formatMs(extractProbe.stats.p95)}`
        : "No successful extraction samples were recorded.",
      remediation: [
        "Validate OpenAI model/timeout settings and reduce prompt payload size if latency regresses."
      ]
    }
  ];
}

function printChecks(checks) {
  let requiredTotal = 0;
  let requiredFailed = 0;
  let advisoryWarnings = 0;

  for (const check of checks) {
    if (check.required) {
      requiredTotal += 1;
    }

    let status = "PASS";
    if (!check.ok && check.required) {
      status = "FAIL";
      requiredFailed += 1;
    } else if (!check.ok && !check.required) {
      status = "WARN";
      advisoryWarnings += 1;
    }

    console.log(`[${status}] ${check.label}`);
    if (check.detail) {
      console.log(`  Detail: ${check.detail}`);
    }
    if (!check.ok && Array.isArray(check.remediation)) {
      for (const remediation of check.remediation) {
        console.log(`  Remediation: ${remediation}`);
      }
    }
    console.log("");
  }

  return {
    requiredTotal,
    requiredFailed,
    advisoryWarnings
  };
}

function printProbeMetrics({ transcribeProbe, extractProbe }) {
  printMetricGroup("Transcription", transcribeProbe);
  printMetricGroup("Extraction", extractProbe);
}

function printMetricGroup(label, probe) {
  console.log(`${label} metrics`);
  console.log(`${"-".repeat(label.length + 8)}`);
  console.log(`Samples: ${probe.sampleSize}`);
  console.log(`Successes: ${probe.successCount}`);
  console.log(`Success rate: ${toPercent(probe.successRate)}`);

  if (probe.stats) {
    console.log(`Latency min: ${formatMs(probe.stats.min)}`);
    console.log(`Latency p50: ${formatMs(probe.stats.p50)}`);
    console.log(`Latency p95: ${formatMs(probe.stats.p95)}`);
    console.log(`Latency max: ${formatMs(probe.stats.max)}`);
    console.log(`Latency avg: ${formatMs(probe.stats.avg)}`);
  } else {
    console.log("Latency: no successful samples");
  }

  if (probe.failures.size > 0) {
    console.log("Failure reasons:");
    for (const [reason, count] of probe.failures.entries()) {
      console.log(`  - ${reason}: ${count}`);
    }
  }
  console.log("");
}

function printSummary({ summary, config }) {
  console.log("Summary");
  console.log("-------");
  console.log(`Required checks failed: ${summary.requiredFailed}/${summary.requiredTotal}`);
  console.log(`Advisories: ${summary.advisoryWarnings}`);
  console.log(
    `Targets: successRate>=${toPercent(config.successRateTarget)}, transcribeP95<=${config.transcribeP95TargetMs}ms, extractP95<=${config.extractP95TargetMs}ms`
  );

  if (summary.requiredFailed > 0) {
    console.log("Probe result: FAIL");
    console.log("SLO gate is not ready. Resolve failures before widening rollout.");
    return;
  }

  if (summary.advisoryWarnings > 0) {
    console.log("Probe result: PASS (with advisories)");
    console.log("Required SLO gate checks passed; review advisories before broad rollout.");
    return;
  }

  console.log("Probe result: PASS");
  console.log("All required SLO gate checks passed.");
}

function printHeader({
  nowIso,
  config,
  readiness,
  audioBytes
}) {
  console.log("Tradeflow Provider SLO Probe");
  console.log("----------------------------");
  console.log(`Timestamp: ${nowIso}`);
  console.log(`Audio sample: ${basename(config.audioFilePath)} (${audioBytes} bytes, mime=${config.audioMimeType})`);
  console.log(`Sample size: ${config.sampleSize}`);
  console.log(`Strict mode: ${readiness.strictMode}`);
  console.log(`Readiness: ready=${readiness.ready}, transcription=${readiness.transcription.configured}, extraction=${readiness.extraction.configured}`);
  console.log("");
}

function printConfigErrors(errors) {
  console.error("Tradeflow Provider SLO Probe");
  console.error("----------------------------");
  console.error("Configuration errors:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  console.error("");
  console.error("Required env:");
  console.error("- TRADEFLOW_PROVIDER_SLO_AUDIO_FILE");
  console.error("- TRADEFLOW_DEEPGRAM_API_KEY");
  console.error("- TRADEFLOW_OPENAI_API_KEY");
}

function computeStats(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const count = sorted.length;
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    min: sorted[0],
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[count - 1],
    avg: total / count
  };
}

function percentile(sortedValues, ratio) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) {
    return 0;
  }

  const clamped = Math.max(0, Math.min(1, ratio));
  const index = Math.ceil(clamped * sortedValues.length) - 1;
  const resolvedIndex = Math.max(0, Math.min(sortedValues.length - 1, index));
  return sortedValues[resolvedIndex];
}

function durationMs(startHrTime) {
  const diffNs = process.hrtime.bigint() - startHrTime;
  return Number(diffNs) / 1_000_000;
}

function registerFailure(map, reason) {
  const key = sanitizeReason(reason || "unknown_error");
  map.set(key, (map.get(key) || 0) + 1);
}

function reasonFromError(error) {
  if (error instanceof ProviderRequestError) {
    return sanitizeReason(`${error.message} (status_${error.statusCode})`);
  }
  return sanitizeReason(error?.message || "provider_error");
}

function parsePositiveInteger(rawValue, fallback, { min, max }) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return { ok: true, value: fallback };
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return {
      ok: false,
      value: fallback,
      error: `Value '${rawValue}' must be an integer.`
    };
  }

  if (parsed < min || parsed > max) {
    return {
      ok: false,
      value: fallback,
      error: `Value '${rawValue}' must be between ${min} and ${max}.`
    };
  }

  return {
    ok: true,
    value: parsed
  };
}

function parseRatio(rawValue, fallback) {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return { ok: true, value: fallback };
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    return {
      ok: false,
      value: fallback,
      error: `Value '${rawValue}' must be a decimal ratio between 0 and 1.`
    };
  }

  return {
    ok: true,
    value: parsed
  };
}

function parseBooleanEnv(value, defaultValue) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value !== "string") {
    return defaultValue;
  }

  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

function sanitizeString(value, maxLength) {
  if (typeof value === "string") {
    return value.trim().slice(0, maxLength);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return "";
}

function sanitizeReason(value) {
  const normalized = sanitizeString(value, 160)
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_().:-]/g, "");
  return normalized || "provider_error";
}

function inferMimeTypeFromPath(filePath) {
  const extension = extname(filePath).toLowerCase();
  switch (extension) {
    case ".wav":
      return "audio/wav";
    case ".mp3":
      return "audio/mpeg";
    case ".m4a":
      return "audio/mp4";
    case ".webm":
      return "audio/webm";
    case ".ogg":
      return "audio/ogg";
    default:
      return "";
  }
}

function toPercent(value) {
  if (!Number.isFinite(value)) {
    return "0.00%";
  }
  return `${(value * 100).toFixed(2)}%`;
}

function formatMs(value) {
  if (!Number.isFinite(value)) {
    return "0.00ms";
  }
  return `${value.toFixed(2)}ms`;
}
