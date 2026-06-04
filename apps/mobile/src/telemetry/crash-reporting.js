import { sanitizeString } from "../utils/sanitize.js";

const HANDLED_ERROR_BREADCRUMB_CATEGORY = "tradeflow.handled_error";
const API_BREADCRUMB_CATEGORY = "tradeflow.api";
const HANDLED_ERROR_MESSAGE_PREFIX = "Tradeflow handled error";

const crashReportingState = {
  initPromise: null,
  sentry: null,
  enabled: false,
  metadata: null
};

export function initializeCrashReporting() {
  if (crashReportingState.initPromise) {
    return crashReportingState.initPromise;
  }

  const dsn = resolveSentryDsn();
  if (!dsn || !isSupportedRuntime()) {
    crashReportingState.initPromise = Promise.resolve(false);
    return crashReportingState.initPromise;
  }

  crashReportingState.initPromise = (async () => {
    try {
      const [sentryModule, constantsModule] = await Promise.all([
        import("@sentry/react-native"),
        import("expo-constants")
      ]);

      const Sentry = resolveModuleNamespace(sentryModule);
      if (!Sentry || typeof Sentry.init !== "function") {
        return false;
      }

      const Constants = resolveModuleNamespace(constantsModule);
      const metadata = buildAppMetadata(Constants);
      crashReportingState.metadata = metadata;

      Sentry.init({
        dsn,
        release: metadata.release,
        dist: metadata.dist,
        environment: metadata.environment,
        debug: metadata.debug,
        beforeSend: redactEventForSentry,
        beforeBreadcrumb: keepSafeBreadcrumb
      });

      applyGlobalMetadata(Sentry, metadata);
      crashReportingState.sentry = Sentry;
      crashReportingState.enabled = true;
      return true;
    } catch {
      crashReportingState.enabled = false;
      crashReportingState.sentry = null;
      crashReportingState.metadata = null;
      return false;
    }
  })();

  return crashReportingState.initPromise;
}

export async function captureHandledError(error, context, details = {}) {
  try {
    if (!resolveSentryDsn() || !isSupportedRuntime()) {
      return false;
    }

    await initializeCrashReporting();
    const Sentry = crashReportingState.sentry;
    if (!crashReportingState.enabled || !Sentry) {
      return false;
    }

    const safeContext = normalizeTagValue(context, "default");
    const safeName = normalizeTagValue(details?.name, "Error");
    const safeStatus = normalizeStatus(details?.status);
    const hasApprovedJob = Boolean(details?.hasApprovedJob);
    const safeMessage = buildHandledErrorMessage(safeContext, safeName);
    const captureTarget = error instanceof Error ? error : buildSyntheticHandledError(safeContext, safeName);

    Sentry.withScope((scope) => {
      scope.setLevel("error");
      scope.setTag("tradeflow.error_context", safeContext);
      scope.setTag("tradeflow.error_name", safeName);
      scope.setTag("tradeflow.error_status", safeStatus === null ? "unknown" : String(safeStatus));
      scope.setTag("tradeflow.has_approved_job", hasApprovedJob ? "true" : "false");
      scope.setContext("tradeflow_handled_error", {
        context: safeContext,
        name: safeName,
        status: safeStatus,
        hasApprovedJob
      });
      Sentry.addBreadcrumb({
        category: HANDLED_ERROR_BREADCRUMB_CATEGORY,
        level: "warning",
        message: safeMessage,
        data: {
          context: safeContext,
          name: safeName,
          status: safeStatus === null ? "unknown" : String(safeStatus),
          hasApprovedJob
        }
      });
      Sentry.captureException(captureTarget);
    });

    return true;
  } catch {
    return false;
  }
}

export async function recordApiBreadcrumb({
  routePattern,
  label,
  method,
  status,
  outcome,
  requestId,
  clientRequestId
} = {}) {
  try {
    if (!resolveSentryDsn() || !isSupportedRuntime()) {
      return false;
    }

    await initializeCrashReporting();
    const Sentry = crashReportingState.sentry;
    if (!crashReportingState.enabled || !Sentry || typeof Sentry.addBreadcrumb !== "function") {
      return false;
    }

    const safeRoutePattern = normalizeRoutePattern(routePattern || label, "/request");
    const safeMethod = normalizeTagValue(method, "GET");
    const safeOutcome = normalizeTagValue(outcome, "ok");
    const safeStatus = normalizeStatus(status);
    const safeRequestId = normalizeCorrelationId(requestId);
    const safeClientRequestId = normalizeCorrelationId(clientRequestId);
    const breadcrumbLevel = safeOutcome === "error" || safeOutcome === "network_error" || safeOutcome === "blocked"
      ? "warning"
      : "info";

    Sentry.addBreadcrumb({
      category: API_BREADCRUMB_CATEGORY,
      level: breadcrumbLevel,
      message: `${safeMethod} ${safeRoutePattern}`,
      data: {
        routePattern: safeRoutePattern,
        method: safeMethod,
        status: safeStatus === null ? "unknown" : String(safeStatus),
        outcome: safeOutcome,
        requestId: safeRequestId,
        clientRequestId: safeClientRequestId
      }
    });

    return true;
  } catch {
    return false;
  }
}

function resolveSentryDsn() {
  return sanitizeString(process.env.EXPO_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN, "");
}

function isSupportedRuntime() {
  if (typeof navigator !== "undefined" && sanitizeString(navigator.product, "") === "ReactNative") {
    return true;
  }

  return typeof document !== "undefined";
}

function resolveModuleNamespace(moduleValue) {
  return moduleValue?.default && typeof moduleValue.default === "object"
    ? moduleValue.default
    : moduleValue;
}

function buildAppMetadata(Constants) {
  const appVersion = normalizeMetadataValue(Constants?.expoConfig?.version, "0.0.0");
  const androidVersionCode = normalizeMetadataValue(Constants?.expoConfig?.android?.versionCode, "");
  const iosBuildNumber = normalizeMetadataValue(Constants?.expoConfig?.ios?.buildNumber, "");
  const buildIdentifier = sanitizeString(androidVersionCode || iosBuildNumber, "");
  const runtimeVersion = normalizeMetadataValue(Constants?.expoConfig?.runtimeVersion, "");
  const executionEnvironment = normalizeMetadataValue(Constants?.executionEnvironment, "unknown");
  const environment = sanitizeString(
    process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT || process.env.EAS_BUILD_PROFILE,
    ""
  ) || (process.env.NODE_ENV === "production" ? "production" : "development");
  const release = buildIdentifier
    ? `tradeflow-mobile@${appVersion}+${buildIdentifier}`
    : `tradeflow-mobile@${appVersion}`;

  return {
    appVersion,
    buildIdentifier,
    dist: buildIdentifier || undefined,
    environment,
    executionEnvironment,
    release,
    runtimeVersion,
    debug: process.env.NODE_ENV !== "production"
  };
}

function applyGlobalMetadata(Sentry, metadata) {
  if (typeof Sentry.setTag !== "function") {
    return;
  }

  Sentry.setTag("tradeflow.app_version", metadata.appVersion);
  Sentry.setTag("tradeflow.app_build", metadata.buildIdentifier || "unbuilt");
  Sentry.setTag("tradeflow.execution_environment", metadata.executionEnvironment);
  Sentry.setTag("tradeflow.runtime_version", metadata.runtimeVersion || "unknown");

  if (typeof Sentry.setContext === "function") {
    Sentry.setContext("tradeflow_app", {
      version: metadata.appVersion,
      build: metadata.buildIdentifier || "unbuilt",
      runtimeVersion: metadata.runtimeVersion || "",
      executionEnvironment: metadata.executionEnvironment
    });
  }
}

function redactEventForSentry(event) {
  if (!event || typeof event !== "object") {
    return event;
  }

  const nextEvent = { ...event };
  delete nextEvent.user;
  delete nextEvent.request;

  if (Array.isArray(nextEvent.breadcrumbs)) {
    const safeBreadcrumbs = nextEvent.breadcrumbs
      .map((breadcrumb) => keepSafeBreadcrumb(breadcrumb))
      .filter(Boolean);

    if (safeBreadcrumbs.length > 0) {
      nextEvent.breadcrumbs = safeBreadcrumbs;
    } else {
      delete nextEvent.breadcrumbs;
    }
  }

  if (nextEvent.exception && Array.isArray(nextEvent.exception.values) && nextEvent.exception.values.length > 0) {
    const exceptionType = normalizeTagValue(nextEvent.exception.values[0]?.type, "Error");
    nextEvent.message = `Tradeflow crash: ${exceptionType}`;
    nextEvent.exception = {
      ...nextEvent.exception,
      values: nextEvent.exception.values.map((value) => ({
        ...value,
        value: `${normalizeTagValue(value?.type, "Error")} [redacted]`
      }))
    };
  } else if (typeof nextEvent.message === "string") {
    nextEvent.message = sanitizePublicMessage(nextEvent.message);
  }

  return nextEvent;
}

function keepSafeBreadcrumb(breadcrumb) {
  const category = sanitizeString(breadcrumb?.category, "");
  if (category === HANDLED_ERROR_BREADCRUMB_CATEGORY) {
    return sanitizeHandledErrorBreadcrumb(breadcrumb);
  }
  if (category === API_BREADCRUMB_CATEGORY) {
    return sanitizeApiBreadcrumb(breadcrumb);
  }

  return null;
}

function sanitizeHandledErrorBreadcrumb(breadcrumb) {
  const data = breadcrumb && typeof breadcrumb.data === "object" && !Array.isArray(breadcrumb.data)
    ? breadcrumb.data
    : {};
  const safeStatus = normalizeStatus(data.status);

  return {
    ...breadcrumb,
    category: HANDLED_ERROR_BREADCRUMB_CATEGORY,
    message: sanitizePublicMessage(breadcrumb?.message || ""),
    data: {
      context: normalizeTagValue(data.context, "default"),
      name: normalizeTagValue(data.name, "Error"),
      status: safeStatus === null ? "unknown" : String(safeStatus),
      hasApprovedJob: Boolean(data.hasApprovedJob)
    }
  };
}

function sanitizeApiBreadcrumb(breadcrumb) {
  const data = breadcrumb && typeof breadcrumb.data === "object" && !Array.isArray(breadcrumb.data)
    ? breadcrumb.data
    : {};
  const safeStatus = normalizeStatus(data.status);

  return {
    ...breadcrumb,
    category: API_BREADCRUMB_CATEGORY,
    message: sanitizePublicMessage(breadcrumb?.message || ""),
    data: {
      routePattern: normalizeRoutePattern(data.routePattern || data.label, "/request"),
      method: normalizeTagValue(data.method, "GET"),
      status: safeStatus === null ? "unknown" : String(safeStatus),
      outcome: normalizeTagValue(data.outcome, "ok"),
      requestId: normalizeCorrelationId(data.requestId),
      clientRequestId: normalizeCorrelationId(data.clientRequestId)
    }
  };
}

function buildHandledErrorMessage(context, name) {
  return `${HANDLED_ERROR_MESSAGE_PREFIX} in ${context} (${name})`;
}

function buildSyntheticHandledError(context, name) {
  const syntheticError = new Error(buildHandledErrorMessage(context, name));
  syntheticError.name = name;
  return syntheticError;
}

function sanitizePublicMessage(value) {
  const text = sanitizeString(value, "");
  if (!text) {
    return "";
  }

  const withoutTokens = text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]");
  const withoutUrls = withoutTokens.replace(/https?:\/\/[^\s)]+/gi, "[redacted-url]");
  const normalized = withoutUrls.replace(/\s+/g, " ").trim();
  if (normalized.length <= 120) {
    return normalized;
  }

  return `${normalized.slice(0, 117)}...`;
}

function normalizeTagValue(value, fallback) {
  const text = sanitizeString(typeof value === "number" ? String(value) : value, fallback);
  const normalized = text
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9._:-]/g, "_")
    .slice(0, 200);
  return normalized || fallback;
}

function normalizeMetadataValue(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return sanitizeString(value, fallback);
}

function normalizeRoutePattern(value, fallback) {
  const text = sanitizeString(value, "");
  if (!text) {
    return fallback;
  }

  const normalized = text
    .replace(/\s+/g, "")
    .replace(/[^a-zA-Z0-9/._:-]/g, "");

  if (!normalized) {
    return fallback;
  }

  const prefixed = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return prefixed.slice(0, 160);
}

function normalizeCorrelationId(value) {
  const text = sanitizeString(value, "");
  if (!text) {
    return "";
  }

  return text.slice(0, 160);
}

function normalizeStatus(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const status = Number(value);
  return Number.isFinite(status) ? status : null;
}
