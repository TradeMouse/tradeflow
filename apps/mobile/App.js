import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, BackHandler, Linking, Platform, SafeAreaView, StyleSheet, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createTradeflowClient } from "./src/api/tradeflow-client";
import { buildQuickDraftJob } from "./src/jobs/create-job-draft";
import {
  createExpoNotificationClient,
  syncJobReminders
} from "./src/jobs/job-reminders";
import { BackendConfigScreen } from "./src/screens/backend-config-screen";
import { JobDetailScreen } from "./src/screens/job-detail-screen";
import { JobListScreen } from "./src/screens/job-list-screen";
import { ProductOnboardingScreen } from "./src/screens/product-onboarding-screen";
import { loadBackendConfig, resolveAuthToken, saveBackendConfig } from "./src/storage/backend-config-store";
import { completeProductOnboarding, loadProductOnboardingState } from "./src/storage/product-onboarding-store";
import { clearBackendCredentials, shouldResetLocalJobState } from "./src/storage/local-device-state.js";
import { ScreenErrorBoundary } from "./src/ui/screen-error-boundary";
import { LoadingState } from "./src/ui/loading-state.js";
import { classifyOfflineSyncError, createOfflineOperationQueue } from "./src/sync/offline-operation-queue";
import { initializeCrashReporting } from "./src/telemetry/crash-reporting";
import { COLORS } from "./src/ui/theme.js";
import { logUiError, toUserFacingErrorMessage } from "./src/ui/user-facing-error";
import { sanitizeString } from "./src/utils/sanitize.js";
import { normalizeSessionAuth, sessionAuthEquals } from "./src/utils/session-auth.js";

let notificationClientPromise = null;

async function loadNotificationClient() {
  if (!notificationClientPromise) {
    notificationClientPromise = import("expo-notifications")
      .then((module) => createExpoNotificationClient(module))
      .catch(() => null);
  }
  return notificationClientPromise;
}

const SCREEN = Object.freeze({
  CONFIG: "config",
  ONBOARDING: "onboarding",
  JOBS: "jobs",
  DETAIL: "detail"
});

const EMPTY_QUEUE_SNAPSHOT = Object.freeze({
  totalCount: 0,
  pendingCount: 0,
  conflictCount: 0,
  nextRetryAt: "",
  operations: []
});

void initializeCrashReporting();

export default function App() {
  const [screen, setScreen] = useState(SCREEN.JOBS);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [clearingWorkspace, setClearingWorkspace] = useState(false);
  const [productOnboardingComplete, setProductOnboardingComplete] = useState(false);
  const [productOnboardingSaving, setProductOnboardingSaving] = useState(false);
  const [backendConfig, setBackendConfig] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState("");
  const [selectedJob, setSelectedJob] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [approveLoading, setApproveLoading] = useState(false);
  const [depositLoading, setDepositLoading] = useState(false);
  const [captureProcessing, setCaptureProcessing] = useState(false);
  const [captureStatusText, setCaptureStatusText] = useState("");
  const [captureResultText, setCaptureResultText] = useState("");
  const [captureReviewState, setCaptureReviewState] = useState(null);
  const [creatingJob, setCreatingJob] = useState(false);
  const [savingJobDetails, setSavingJobDetails] = useState(false);
  const [offlineQueueSnapshot, setOfflineQueueSnapshot] = useState(() => ({
    ...EMPTY_QUEUE_SNAPSHOT
  }));
  const [offlineQueueFlushing, setOfflineQueueFlushing] = useState(false);
  const [offlineQueueContextSyncing, setOfflineQueueContextSyncing] = useState(false);
  const backendConfigRef = useRef(null);
  const localDeviceContextRef = useRef(0);
  const screenHistoryRef = useRef([]);

  const offlineQueue = useMemo(
    () => createOfflineOperationQueue({ storage: AsyncStorage }),
    []
  );
  const syncOfflineQueueContext = useCallback(async (config) => {
    setOfflineQueueContextSyncing(true);
    try {
      const contextFingerprint = buildOfflineQueueContextFingerprint(config);
      const result = await offlineQueue.syncContext(contextFingerprint);
      const snapshot = toQueueSnapshot(result);
      setOfflineQueueSnapshot(snapshot);
      return {
        ...result,
        ...snapshot,
        removedCount: Math.max(0, Number(result?.removedCount || 0)),
        contextChanged: Boolean(result?.contextChanged)
      };
    } catch (error) {
      logUiError("offline_queue_sync_context", error);
      return null;
    } finally {
      setOfflineQueueContextSyncing(false);
    }
  }, [offlineQueue]);

  const clearVisibleJobState = useCallback(() => {
    localDeviceContextRef.current += 1;
    screenHistoryRef.current = [];
    setJobs([]);
    setJobsError("");
    setSelectedJob(null);
    setDetailLoading(false);
    setDetailError("");
    setApproveLoading(false);
    setCaptureProcessing(false);
    setCaptureStatusText("");
    setCaptureResultText("");
    setCaptureReviewState(null);
    setCreatingJob(false);
    setSavingJobDetails(false);
    setJobsLoading(false);
    setOfflineQueueFlushing(false);
    setOfflineQueueSnapshot({ ...EMPTY_QUEUE_SNAPSHOT });
  }, []);

  const navigateTo = useCallback((nextScreen) => {
    setScreen((current) => {
      if (current !== nextScreen) {
        screenHistoryRef.current = [...screenHistoryRef.current, current];
      }
      return nextScreen;
    });
  }, []);

  const replaceScreen = useCallback((nextScreen) => {
    screenHistoryRef.current = [];
    setScreen(nextScreen);
  }, []);

  const goBackWithinApp = useCallback(() => {
    const history = screenHistoryRef.current;
    if (history.length > 0) {
      const previousScreen = history[history.length - 1];
      screenHistoryRef.current = history.slice(0, -1);
      setScreen(previousScreen);
      return true;
    }

    // Returning true here tells the hardwareBackPress handler the press was
    // handled, which on the root screen means Android back does nothing instead
    // of backgrounding the app. Return false so the OS default takes over.
    return false;
  }, []);

  const isStaleLocalDeviceContext = useCallback((contextFingerprint) => (
    contextFingerprint !== localDeviceContextRef.current
  ), []);

  useEffect(() => {
    if (Platform.OS !== "android") {
      return undefined;
    }

    const subscription = BackHandler.addEventListener("hardwareBackPress", goBackWithinApp);
    return () => subscription.remove();
  }, [goBackWithinApp]);

  const handleSessionAuthChanged = useCallback(async (nextSessionAuth) => {
    const normalizedSessionAuth = normalizeSessionAuth(nextSessionAuth);
    const currentConfig = backendConfigRef.current;
    if (currentConfig) {
      if (!sessionAuthEquals(currentConfig.sessionAuth, normalizedSessionAuth)) {
        const nextConfig = {
          ...currentConfig,
          sessionAuth: normalizedSessionAuth
        };

        if (!normalizedSessionAuth) {
          clearVisibleJobState();
        }
        await syncOfflineQueueContext(nextConfig);
        backendConfigRef.current = nextConfig;
        setBackendConfig(nextConfig);

        void saveBackendConfig(nextConfig).catch((error) => {
          logUiError("session_sync", error);
        });
      }
    }

    if (!normalizedSessionAuth) {
      navigateTo(SCREEN.CONFIG);
    }
  }, [clearVisibleJobState, navigateTo, syncOfflineQueueContext]);

  const client = useMemo(
    () => (backendConfig
      ? createTradeflowClient({
        ...backendConfig,
        onSessionAuthChanged: handleSessionAuthChanged
      })
      : null),
    [backendConfig, handleSessionAuthChanged]
  );

  useEffect(() => {
    let active = true;

    (async () => {
      const [config, onboardingState] = await Promise.all([
        loadBackendConfig(),
        loadProductOnboardingState(AsyncStorage)
      ]);
      if (!active) {
        return;
      }

      await syncOfflineQueueContext(config);
      if (!active) {
        return;
      }

      backendConfigRef.current = config;
      setBackendConfig(config);
      setProductOnboardingComplete(onboardingState.completed);
      if (!hasUsableAuth(config)) {
        replaceScreen(SCREEN.CONFIG);
      } else if (!onboardingState.completed) {
        replaceScreen(SCREEN.ONBOARDING);
      }
      setBootstrapping(false);
    })();

    return () => {
      active = false;
    };
  }, [replaceScreen, syncOfflineQueueContext]);

  const upsertJobInState = useCallback((job) => {
    if (!job || !job.id) {
      return;
    }

    setSelectedJob((current) => (current?.id === job.id ? job : current));
    setJobs((previous) => {
      const hasExisting = previous.some((item) => item.id === job.id);
      const next = hasExisting
        ? previous.map((item) => (item.id === job.id ? job : item))
        : [...previous, job];

      return next
        .slice()
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    });
  }, []);

  const refreshOfflineQueueSnapshot = useCallback(async () => {
    const snapshot = await offlineQueue.getSnapshot();
    setOfflineQueueSnapshot(snapshot);
    return snapshot;
  }, [offlineQueue]);

  const flushOfflineQueue = useCallback(async ({ force = false } = {}) => {
    if (!client) {
      return refreshOfflineQueueSnapshot();
    }

    setOfflineQueueFlushing(true);

    try {
      const result = await offlineQueue.flush({
        force,
        runSave: ({ job }) => client.saveJob(job),
        runSend: ({ job, customerMessage }) => client.approveAndSend(job, customerMessage)
      });

      for (const job of result.appliedJobs || []) {
        upsertJobInState(job);
      }

      const snapshot = toQueueSnapshot(result);
      setOfflineQueueSnapshot(snapshot);
      return {
        ...result,
        ...snapshot
      };
    } catch (error) {
      logUiError("offline_queue_flush", error);
      return refreshOfflineQueueSnapshot();
    } finally {
      setOfflineQueueFlushing(false);
    }
  }, [client, offlineQueue, refreshOfflineQueueSnapshot, upsertJobInState]);

  const queueOperationFromFailure = useCallback(async ({
    kind,
    job,
    customerMessage,
    error
  }) => {
    const classification = classifyOfflineSyncError(error);
    if (classification.type !== "transient" && classification.type !== "conflict") {
      return {
        classification,
        snapshot: null
      };
    }

    const snapshot = kind === "send"
      ? await offlineQueue.enqueueSend(job, customerMessage, { error })
      : await offlineQueue.enqueueSave(job, { error });
    setOfflineQueueSnapshot(snapshot);
    return {
      classification,
      snapshot
    };
  }, [offlineQueue]);

  const handleRetryOfflineQueue = useCallback(async (jobId) => {
    const normalizedJobId = sanitizeString(jobId, "");
    await offlineQueue.retryNow({
      ...(normalizedJobId ? { jobId: normalizedJobId } : {})
    });
    setOfflineQueueSnapshot(await offlineQueue.getSnapshot());
    await flushOfflineQueue({ force: true });
  }, [flushOfflineQueue, offlineQueue]);

  const handleClearJobConflicts = useCallback(async (jobId) => {
    const normalizedJobId = sanitizeString(jobId, "");
    if (!normalizedJobId) {
      return 0;
    }

    try {
      const result = await offlineQueue.clearJobConflicts(normalizedJobId);
      setOfflineQueueSnapshot(toQueueSnapshot(result));
      return Math.max(0, Number(result?.removedCount || 0));
    } catch (error) {
      logUiError("offline_queue_clear_job_conflicts", error);
      return 0;
    }
  }, [offlineQueue]);

  const handleClearAllConflicts = useCallback(async () => {
    try {
      const result = await offlineQueue.clearAllConflicts();
      setOfflineQueueSnapshot(toQueueSnapshot(result));
      return Math.max(0, Number(result?.removedCount || 0));
    } catch (error) {
      logUiError("offline_queue_clear_all_conflicts", error);
      return 0;
    }
  }, [offlineQueue]);

  useEffect(() => {
    if (!client) {
      return;
    }
    if (offlineQueueContextSyncing) {
      return;
    }
    if (!shouldAutoFlushQueue(offlineQueueSnapshot)) {
      return;
    }

    const delayMs = resolveQueueRetryDelayMs(offlineQueueSnapshot.nextRetryAt);
    const timeoutId = setTimeout(() => {
      void flushOfflineQueue();
    }, delayMs);

    return () => clearTimeout(timeoutId);
  }, [client, flushOfflineQueue, offlineQueueContextSyncing, offlineQueueSnapshot]);

  const syncLocalJobReminders = useCallback(async (jobsToSync) => {
    try {
      const notificationClient = await loadNotificationClient();
      if (!notificationClient) {
        return;
      }
      await syncJobReminders({
        jobs: Array.isArray(jobsToSync) ? jobsToSync : [],
        notificationClient
      });
    } catch (error) {
      logUiError("job_reminders_sync", error);
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    if (!client) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setJobsLoading(true);
    setJobsError("");

    try {
      const data = await client.listJobs();
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      const sorted = data.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      setJobs(sorted);
      void syncLocalJobReminders(sorted);
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("jobs_list", error);
      setJobsError(toUserFacingErrorMessage(error, { context: "jobs_list" }));
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setJobsLoading(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, syncLocalJobReminders]);

  useEffect(() => {
    if (!client) {
      return;
    }

    refreshJobs();
  }, [client, refreshJobs]);

  const openJobDetail = useCallback(async (jobId) => {
    if (!client) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setDetailLoading(true);
    setDetailError("");
    setCaptureResultText("");
    setCaptureStatusText("");
    setCaptureReviewState(null);

    try {
      const payload = await client.getJob(jobId);
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      if (!payload?.job) {
        throw new Error("Job not found.");
      }

      setSelectedJob(payload.job);
      navigateTo(SCREEN.DETAIL);
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("job_detail", error);
      const message = toUserFacingErrorMessage(error, { context: "job_detail" });
      setDetailError(message);
      Alert.alert("Can't Open Job", message);
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setDetailLoading(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo]);

  const refreshSelectedJob = useCallback(async () => {
    if (!client || !selectedJob?.id) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setDetailLoading(true);
    setDetailError("");

    try {
      const payload = await client.getJob(selectedJob.id);
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      if (!payload?.job) {
        throw new Error("Job not found.");
      }

      setSelectedJob(payload.job);
      setJobs((previous) => previous.map((item) => (item.id === payload.job.id ? payload.job : item)));
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("job_refresh", error);
      setDetailError(toUserFacingErrorMessage(error, { context: "job_refresh" }));
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setDetailLoading(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, selectedJob?.id]);

  const handleProcessVoiceCapture = useCallback(async ({ job, uri, mimeType, durationMillis }) => {
    const jobForProcessing = job && job.id ? job : selectedJob;
    if (!client || !jobForProcessing?.id || !uri) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setCaptureProcessing(true);
    setCaptureStatusText("Processing voice note...");
    setCaptureResultText("");
    setCaptureReviewState(null);
    setDetailError("");

    try {
      const audioBase64 = await readFileUriAsBase64(uri);
      const result = await client.processCapturedJob(jobForProcessing, {
        transcript: `Mobile voice note captured (${formatDuration(durationMillis)}).`,
        audioBase64,
        mimeType: sanitizeString(mimeType, "audio/mp4") || "audio/mp4"
      });

      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      if (!result?.job) {
        throw new Error("Backend did not return job after capture processing.");
      }

      upsertJobInState(result.job);
      setCaptureReviewState(result.captureReview || null);
      setCaptureResultText(
        result.captureReview
          ? "Voice note processed. Review the updated fields before sending."
          : "Voice note processed. Your job draft has been updated."
      );
      setCaptureStatusText("");
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("voice_capture", error);
      const message = toUserFacingErrorMessage(error, { context: "voice_capture" });
      setCaptureStatusText("");
      setCaptureReviewState(null);
      setDetailError(message);
      Alert.alert("Voice Note", message);
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setCaptureProcessing(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, selectedJob, upsertJobInState]);

  const handleClearCaptureReview = useCallback(() => {
    setCaptureReviewState(null);
  }, []);

  const handleAttachPhoto = useCallback(async ({ uri, width, height }) => {
    if (!client || !selectedJob?.id || !uri) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setCaptureProcessing(true);
    setCaptureStatusText("Uploading photo...");
    setCaptureResultText("");
    setCaptureReviewState(null);
    setDetailError("");

    try {
      const photoName = `mobile-photo-${Date.now()}.jpg`;
      const imageBase64 = await readFileUriAsBase64(uri, {
        readError: "Could not read photo file from device.",
        encodeError: "Could not encode captured photo."
      });
      const uploadedMedia = await client.uploadMedia({
        imageBase64,
        mimeType: "image/jpeg",
        fileName: photoName,
        width,
        height
      });
      const photoUrl = sanitizeString(uploadedMedia?.url, "");
      assertPersistablePhotoUrl(photoUrl);
      const description = width && height ? `${width}x${height}` : "";

      const nextPhotos = Array.isArray(selectedJob.photos) ? selectedJob.photos.slice() : [];
      nextPhotos.push({
        name: description ? `${photoName} (${description})` : photoName,
        url: photoUrl
      });

      const payload = await client.saveJob({
        ...selectedJob,
        photos: nextPhotos
      });

      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      if (!payload?.job) {
        throw new Error("Backend did not return job after photo save.");
      }

      upsertJobInState(payload.job);
      setCaptureStatusText("");
      setCaptureResultText("Photo added to this job.");
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("photo_capture", error);
      const message = toUserFacingErrorMessage(error, { context: "photo_capture" });
      setCaptureStatusText("");
      setDetailError(message);
      Alert.alert("Photo", message);
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setCaptureProcessing(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, selectedJob, upsertJobInState]);

  const handleApproveAndSend = useCallback(async (job, customerMessage) => {
    if (!client) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setApproveLoading(true);
    setDetailError("");

    try {
      const payload = await client.approveAndSend(job, customerMessage);
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      if (!payload?.job) {
        throw new Error("Missing job payload from backend.");
      }

      setSelectedJob(payload.job);
      setJobs((previous) => previous.map((item) => (item.id === payload.job.id ? payload.job : item)));
      setCaptureReviewState(null);
      const deliveryStatus = sanitizeString(
        payload?.delivery?.status || payload?.job?.delivery?.status,
        ""
      ).toLowerCase();
      if (deliveryStatus === "pending_consent") {
        Alert.alert(
          "Consent Sent",
          "Consent link sent. After the customer opts in, tap Queue Estimate to send the follow-up message."
        );
      } else {
        Alert.alert("Job Sent", "Estimate sent and recorded.");
      }
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("approve_send", error);
      const jobForQueue = error?.approvedJob || job;
      if (error?.approvedJob) {
        setSelectedJob(error.approvedJob);
        setJobs((previous) =>
          previous.map((item) => (item.id === error.approvedJob.id ? error.approvedJob : item))
        );
      }

      if (jobForQueue?.id) {
        const queued = await queueOperationFromFailure({
          kind: "send",
          job: jobForQueue,
          customerMessage,
          error
        });

        if (queued.classification?.type === "transient") {
          const queueMessage = "Send queued for retry. It will replay automatically when connectivity stabilizes.";
          setDetailError(queueMessage);
          setCaptureResultText(queueMessage);
          Alert.alert("Send Job", queueMessage);
          return;
        }

        if (queued.classification?.type === "conflict") {
          const queueMessage = "Send conflict detected. Review the latest job state, then tap Retry Queue.";
          setDetailError(queueMessage);
          Alert.alert("Send Job", queueMessage);
          return;
        }
      }

      const message = toUserFacingErrorMessage(error, { context: "approve_send" });
      setDetailError(message);
      Alert.alert("Send Job", message);
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setApproveLoading(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, queueOperationFromFailure]);

  const handleRequestDeposit = useCallback(async (job, amount) => {
    if (!client || !job?.id) {
      return;
    }

    const requestContext = localDeviceContextRef.current;
    setDepositLoading(true);
    setDetailError("");

    try {
      const payload = await client.createDepositCheckout(job.id, {
        amount,
        currency: "USD"
      });
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }

      const nextJob = payload?.job;
      if (!nextJob) {
        throw new Error("Missing job payload from deposit checkout.");
      }

      setSelectedJob(nextJob);
      setJobs((previous) => previous.map((item) => (item.id === nextJob.id ? nextJob : item)));

      const checkoutUrl = sanitizeString(payload?.deposit?.checkoutUrl || nextJob.depositCheckoutUrl, "");
      if (checkoutUrl) {
        await Linking.openURL(checkoutUrl);
      }

      Alert.alert("Deposit Requested", "Hosted checkout is ready for the customer.");
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return;
      }
      logUiError("deposit_request", error);
      const message = toUserFacingErrorMessage(error, { context: "deposit_request" });
      setDetailError(message);
      Alert.alert("Deposit", message);
      maybeRedirectToConfigForSession(error, navigateTo);
    } finally {
      setDepositLoading(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo]);

  const handleSaveJobChanges = useCallback(async (job) => {
    if (!client || !job?.id) {
      return false;
    }

    const requestContext = localDeviceContextRef.current;
    setSavingJobDetails(true);
    setDetailError("");
    setCaptureResultText("");
    setCaptureReviewState(null);

    try {
      const payload = await client.saveJob(job);
      if (isStaleLocalDeviceContext(requestContext)) {
        return false;
      }
      if (!payload?.job) {
        throw new Error("Backend did not return saved job.");
      }

      upsertJobInState(payload.job);
      setCaptureResultText("Changes saved.");
      return true;
    } catch (error) {
      logUiError("job_save", error);
      const queued = await queueOperationFromFailure({
        kind: "save",
        job,
        error
      });

      if (isStaleLocalDeviceContext(requestContext)) {
        return false;
      }

      if (queued.classification?.type === "transient") {
        const queueMessage = "Changes queued for retry. They will sync automatically when the backend is reachable.";
        setCaptureResultText(queueMessage);
        setDetailError("");
        Alert.alert("Save Job", queueMessage);
        return true;
      }

      if (queued.classification?.type === "conflict") {
        const queueMessage = "Save conflict detected. Refresh the job and resolve differences, then tap Retry Queue.";
        setDetailError(queueMessage);
        Alert.alert("Save Job", queueMessage);
        return true;
      }

      const message = toUserFacingErrorMessage(error, { context: "job_save" });
      setDetailError(message);
      Alert.alert("Save Job", message);
      maybeRedirectToConfigForSession(error, navigateTo);
      return false;
    } finally {
      setSavingJobDetails(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, queueOperationFromFailure, upsertJobInState]);

  const handleSaveConfig = useCallback(async (value) => {
    setSavingConfig(true);

    try {
      const saved = await saveBackendConfig(value);
      if (shouldResetLocalJobState(backendConfigRef.current, saved)) {
        clearVisibleJobState();
      }
      await syncOfflineQueueContext(saved);
      backendConfigRef.current = saved;
      setBackendConfig(saved);
      replaceScreen(!productOnboardingComplete && hasUsableAuth(saved) ? SCREEN.ONBOARDING : SCREEN.JOBS);
    } finally {
      setSavingConfig(false);
    }
  }, [clearVisibleJobState, productOnboardingComplete, replaceScreen, syncOfflineQueueContext]);

  const handleValidateConnection = useCallback(async (value) => {
    try {
      const probeClient = createTradeflowClient({
        ...value,
        runtimePlatform: Platform.OS
      });
      const diagnostics = await probeClient.validateConnection();
      const serviceReady = diagnostics?.health?.ready;

      if (serviceReady === false) {
        return {
          ok: false,
          message: "Connection works, but the service is still starting. Wait a moment and retry."
        };
      }

      const jobCount = Number.isFinite(Number(diagnostics?.jobCount))
        ? Number(diagnostics.jobCount)
        : 0;

      return {
        ok: true,
        message: `Connection looks good. ${jobCount} job(s) available.`
      };
    } catch (error) {
      logUiError("config_validate", error);
      return {
        ok: false,
        message: toUserFacingErrorMessage(error, { context: "config_validate" })
      };
    }
  }, []);

  const handleFetchBilling = useCallback(async () => {
    if (!client) {
      throw new Error("Connect the app before loading plan status.");
    }
    return client.getBilling();
  }, [client]);

  const handleFetchMembers = useCallback(async () => {
    if (!client) {
      throw new Error("Connect the app before loading teammates.");
    }
    return client.listMembers();
  }, [client]);

  const handleInviteMember = useCallback(async ({ displayName } = {}) => {
    if (!client) {
      throw new Error("Connect the app before inviting teammates.");
    }
    return client.inviteMember({ displayName });
  }, [client]);

  const handleRevokeMember = useCallback(async (memberId) => {
    if (!client) {
      throw new Error("Connect the app before removing teammates.");
    }
    return client.revokeMember(memberId);
  }, [client]);

  const handleOpenBillingPortal = useCallback(async () => {
    if (!client) {
      throw new Error("Connect the app before opening billing.");
    }
    return client.createBillingPortalSession();
  }, [client]);

  const handleCreateBillingCheckout = useCallback(async ({ planId, interval } = {}) => {
    if (!client) {
      throw new Error("Connect the app before starting checkout.");
    }
    return client.createBillingCheckout({ planId, interval });
  }, [client]);

  const handleSessionSignIn = useCallback(async (value) => {
    try {
      const probeClient = createTradeflowClient({
        ...value,
        runtimePlatform: Platform.OS
      });
      // Do not pass managed default orgId — access codes resolve their own workspace.
      const result = await probeClient.signInWithAccessCode({
        accessCode: value?.authToken
      });

      return {
        ok: true,
        message: "Session sign-in succeeded. You can save and continue.",
        sessionAuth: result?.sessionAuth || null,
        orgId: result?.orgId || result?.sessionAuth?.orgId || ""
      };
    } catch (error) {
      logUiError("config_sign_in", error);
      return {
        ok: false,
        message: toUserFacingErrorMessage(error, { context: "config_validate" })
      };
    }
  }, []);

  const handleStartFreePilotSignup = useCallback(async ({ orgName, email } = {}) => {
    try {
      const probeClient = createTradeflowClient({
        ...(backendConfigRef.current || backendConfig || {}),
        runtimePlatform: Platform.OS
      });
      return await probeClient.startFreePilotSignup({ orgName, email });
    } catch (error) {
      logUiError("config_signup_start", error);
      throw error;
    }
  }, [backendConfig]);

  const handleConfirmFreePilotSignup = useCallback(async ({ pendingSignupId, code } = {}) => {
    try {
      const probeClient = createTradeflowClient({
        ...(backendConfigRef.current || backendConfig || {}),
        runtimePlatform: Platform.OS
      });
      const created = await probeClient.confirmFreePilotSignup({ pendingSignupId, code });
      const accessCode = sanitizeString(created?.accessCode, "");
      if (!accessCode) {
        throw new Error("Signup did not return an access code.");
      }
      const signIn = await probeClient.signInWithAccessCode({ accessCode });
      return {
        ...created,
        sessionAuth: signIn?.sessionAuth || null,
        orgId: signIn?.orgId || created?.orgId || ""
      };
    } catch (error) {
      logUiError("config_signup_confirm", error);
      throw error;
    }
  }, [backendConfig]);

  const handleSessionSignOut = useCallback(async (value) => {
    const nextConfig = clearBackendCredentials(value || backendConfig || {});

    clearVisibleJobState();
    await syncOfflineQueueContext(nextConfig);
    await saveBackendConfig(nextConfig);
    backendConfigRef.current = nextConfig;
    setBackendConfig(nextConfig);
    replaceScreen(SCREEN.CONFIG);
    return { ok: true };
  }, [backendConfig, clearVisibleJobState, replaceScreen, syncOfflineQueueContext]);

  const handleClearWorkspaceData = useCallback(() => {
    if (!client || clearingWorkspace) {
      return;
    }

    Alert.alert(
      "Clear workspace data?",
      "This removes the current workspace jobs, media, and offline queue from this device. Your session stays active.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear Data",
          style: "destructive",
          onPress: async () => {
            setClearingWorkspace(true);
            try {
              const purgeResult = await client.clearOrgData();
              clearVisibleJobState();

              try {
                const clearedQueue = await offlineQueue.clearAllOperations();
                setOfflineQueueSnapshot(clearedQueue);
              } catch (queueError) {
                logUiError("config_clear_workspace_queue", queueError);
              }

              const removedJobs = Number.isFinite(Number(purgeResult?.deletedCount))
                ? Number(purgeResult.deletedCount)
                : 0;
              const removedMedia = Number.isFinite(Number(purgeResult?.mediaRemovedCount))
                ? Number(purgeResult.mediaRemovedCount)
                : 0;
              Alert.alert(
                "Workspace data cleared",
                `Removed ${removedJobs} job(s) and ${removedMedia} media file(s).`
              );
            } catch (error) {
              logUiError("config_clear_workspace", error);
              Alert.alert(
                "Clear Workspace Data",
                toUserFacingErrorMessage(error, { context: "config_clear_workspace" })
              );
            } finally {
              setClearingWorkspace(false);
            }
          }
        }
      ]
    );
  }, [client, clearingWorkspace, clearVisibleJobState, offlineQueue]);

  const createDraftJob = useCallback(async (jobDraft, context = "create_job", { replace = false } = {}) => {
    if (!client) {
      return false;
    }

    const requestContext = localDeviceContextRef.current;
    const openDetailScreen = () => {
      if (replace) {
        replaceScreen(SCREEN.DETAIL);
        return;
      }

      navigateTo(SCREEN.DETAIL);
    };

    setCreatingJob(true);
    setJobsError("");

    try {
      const payload = await client.saveJob(jobDraft);
      if (isStaleLocalDeviceContext(requestContext)) {
        return false;
      }
      if (!payload?.job) {
        throw new Error("Backend did not return created draft job.");
      }

      upsertJobInState(payload.job);
      setSelectedJob(payload.job);
      setDetailError("");
      setCaptureStatusText("");
      setCaptureResultText("");
      setCaptureReviewState(null);
      openDetailScreen();
      return true;
    } catch (error) {
      if (isStaleLocalDeviceContext(requestContext)) {
        return false;
      }
      logUiError(context, error);
      const queued = await queueOperationFromFailure({
        kind: "save",
        job: jobDraft,
        error
      });

      if (isStaleLocalDeviceContext(requestContext)) {
        return false;
      }

      if (queued.classification?.type === "transient") {
        const queueMessage = "Draft queued for retry. You can keep editing and it will sync when connectivity stabilizes.";
        upsertJobInState(jobDraft);
        setSelectedJob(jobDraft);
        setDetailError("");
        setCaptureStatusText("");
        setCaptureResultText(queueMessage);
        setJobsError(queueMessage);
        openDetailScreen();
        Alert.alert("Create Job", queueMessage);
        return true;
      }

      if (queued.classification?.type === "conflict") {
        const queueMessage = "Draft save conflict detected. Refresh this job, then tap Retry Queue after resolving differences.";
        upsertJobInState(jobDraft);
        setSelectedJob(jobDraft);
        setCaptureStatusText("");
        setCaptureResultText("");
        setCaptureReviewState(null);
        setDetailError(queueMessage);
        setJobsError(queueMessage);
        openDetailScreen();
        Alert.alert("Create Job", queueMessage);
        return true;
      }

      const message = toUserFacingErrorMessage(error, { context });
      setJobsError(message);
      Alert.alert("Create Job", message);
      return false;
    } finally {
      setCreatingJob(false);
    }
  }, [client, isStaleLocalDeviceContext, navigateTo, queueOperationFromFailure, replaceScreen, upsertJobInState]);

  const defaultLaborRate = backendConfig?.defaultLaborRate;

  const handleCreateQuickDraft = useCallback((options) => {
    const draft = buildQuickDraftJob({
      defaultLaborRate
    });
    return createDraftJob(draft, "create_job_quick", options);
  }, [createDraftJob, defaultLaborRate]);

  const handleStartCreateJob = useCallback(() => {
    setJobsError("");
    return handleCreateQuickDraft();
  }, [handleCreateQuickDraft]);

  const markProductOnboardingComplete = useCallback(async ({ skipped = false } = {}) => {
    setProductOnboardingSaving(true);
    try {
      const nextState = await completeProductOnboarding(AsyncStorage, { skipped });
      setProductOnboardingComplete(nextState.completed);
      return nextState;
    } finally {
      setProductOnboardingSaving(false);
    }
  }, []);

  const handleSkipProductOnboarding = useCallback(async () => {
    await markProductOnboardingComplete({ skipped: true });
    replaceScreen(SCREEN.JOBS);
  }, [markProductOnboardingComplete, replaceScreen]);

  const handleStartFirstJobFromOnboarding = useCallback(async () => {
    await markProductOnboardingComplete();
    const created = await handleCreateQuickDraft({ replace: true });
    if (!created) {
      replaceScreen(SCREEN.JOBS);
    }
  }, [handleCreateQuickDraft, markProductOnboardingComplete, replaceScreen]);

  const selectedJobQueueStatus = useMemo(
    () => buildJobQueueStatus(offlineQueueSnapshot, selectedJob?.id),
    [offlineQueueSnapshot, selectedJob?.id]
  );

  let screenContent;
  if (bootstrapping || !backendConfig) {
    screenContent = (
      <LoadingStateScreen
        body="Loading your jobs, sync queue, and saved settings."
        title="Starting Tradeflow"
      />
    );
  } else if (screen === SCREEN.CONFIG) {
    screenContent = (
      <BackendConfigScreen
        initialConfig={backendConfig}
        onSignIn={handleSessionSignIn}
        onSignOut={handleSessionSignOut}
        onStartFreePilotSignup={handleStartFreePilotSignup}
        onConfirmFreePilotSignup={handleConfirmFreePilotSignup}
        onClearWorkspace={handleClearWorkspaceData}
        onValidateConnection={handleValidateConnection}
        onFetchBilling={handleFetchBilling}
        onOpenBillingPortal={handleOpenBillingPortal}
        onCreateBillingCheckout={handleCreateBillingCheckout}
        onFetchMembers={handleFetchMembers}
        onInviteMember={handleInviteMember}
        onRevokeMember={handleRevokeMember}
        onSave={handleSaveConfig}
        saving={savingConfig || clearingWorkspace}
        clearingWorkspace={clearingWorkspace}
      />
    );
  } else if (screen === SCREEN.ONBOARDING) {
    screenContent = (
      <ProductOnboardingScreen
        saving={productOnboardingSaving || creatingJob}
        onSkip={handleSkipProductOnboarding}
        onStartFirstJob={handleStartFirstJobFromOnboarding}
      />
    );
  } else if (screen === SCREEN.DETAIL && selectedJob) {
    screenContent = detailLoading ? (
      <LoadingStateScreen
        body="Tradeflow is applying the recorded changes and refreshing this job."
        title="Applying your recorded changes"
      />
    ) : (
      <JobDetailScreen
        approving={approveLoading}
        depositLoading={depositLoading}
        captureResultText={captureResultText}
        captureReviewState={captureReviewState}
        captureStatusText={captureStatusText}
        errorText={detailError}
        jobs={jobs}
        job={selectedJob}
        mediaBaseUrl={backendConfig?.baseUrl}
        mediaHeaders={buildMediaRequestHeaders(backendConfig)}
        onAddPhoto={handleAttachPhoto}
        onApprove={handleApproveAndSend}
        onRequestDeposit={handleRequestDeposit}
        onBack={goBackWithinApp}
        onOpenConfig={() => navigateTo(SCREEN.CONFIG)}
        onClearCaptureReview={handleClearCaptureReview}
        onProcessVoiceCapture={handleProcessVoiceCapture}
        onRefresh={refreshSelectedJob}
        onClearJobConflicts={handleClearJobConflicts}
        onRetryOfflineQueue={handleRetryOfflineQueue}
        onSaveJob={handleSaveJobChanges}
        processingCapture={captureProcessing}
        queueStatus={selectedJobQueueStatus}
        retryingOfflineQueue={offlineQueueFlushing}
        savingJob={savingJobDetails}
      />
    );
  } else {
    screenContent = (
      <View style={styles.screen}>
        {detailLoading ? (
          <View style={styles.inlineLoader}>
            <LoadingState compact title="Updating job details..." />
          </View>
        ) : null}
        <JobListScreen
          creatingJob={creatingJob}
          errorText={jobsError}
          jobs={jobs}
          loading={jobsLoading}
          onCreateJob={handleStartCreateJob}
          onClearAllConflicts={handleClearAllConflicts}
          onOpenConfig={() => navigateTo(SCREEN.CONFIG)}
          onRefresh={refreshJobs}
          onRetryOfflineQueue={handleRetryOfflineQueue}
          onSelectJob={openJobDetail}
          queueStatus={offlineQueueSnapshot}
          retryingOfflineQueue={offlineQueueFlushing}
        />
      </View>
    );
  }

  return (
    <ScreenErrorBoundary
      key={screen}
      context={`screen_${screen}`}
      title={resolveScreenErrorTitle(screen)}
      message="Tradeflow hit a rendering error while opening this screen. Go back to jobs and try again."
      onDismiss={screen === SCREEN.JOBS ? undefined : () => replaceScreen(SCREEN.JOBS)}
    >
      {screenContent}
    </ScreenErrorBoundary>
  );
}

async function readFileUriAsBase64(uri, { readError, encodeError } = {}) {
  const response = await fetch(uri);
  if (!response.ok) {
    throw new Error(sanitizeString(readError, "Could not read file from device."));
  }

  try {
    const arrayBuffer = await response.arrayBuffer();
    return arrayBufferToBase64(arrayBuffer);
  } catch {
    throw new Error(sanitizeString(encodeError, "Could not encode captured file."));
  }
}

function assertPersistablePhotoUrl(url) {
  const value = sanitizeString(url, "");
  if (!value) {
    throw new Error("Uploaded photo URL is missing.");
  }

  if (/^(?:file|content|ph|assets-library|blob):/i.test(value)) {
    throw new Error("Photo upload did not return a backend URL.");
  }
}

function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let output = "";
  let i = 0;

  while (i < bytes.length) {
    const byte1 = bytes[i++];
    const byte2 = i < bytes.length ? bytes[i++] : Number.NaN;
    const byte3 = i < bytes.length ? bytes[i++] : Number.NaN;

    const enc1 = byte1 >> 2;
    const enc2 = ((byte1 & 3) << 4) | (Number.isNaN(byte2) ? 0 : (byte2 >> 4));
    const enc3 = Number.isNaN(byte2)
      ? 64
      : (((byte2 & 15) << 2) | (Number.isNaN(byte3) ? 0 : (byte3 >> 6)));
    const enc4 = Number.isNaN(byte3) ? 64 : (byte3 & 63);

    output += BASE64_ALPHABET.charAt(enc1);
    output += BASE64_ALPHABET.charAt(enc2);
    output += enc3 === 64 ? "=" : BASE64_ALPHABET.charAt(enc3);
    output += enc4 === 64 ? "=" : BASE64_ALPHABET.charAt(enc4);
  }

  return output;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function formatDuration(durationMillis) {
  const millis = Number(durationMillis);
  if (!Number.isFinite(millis) || millis <= 0) {
    return "0s";
  }

  const totalSeconds = Math.max(1, Math.round(millis / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `${seconds}s`;
  }

  return `${minutes}m ${seconds}s`;
}

function buildMediaRequestHeaders(config) {
  const authToken = sanitizeString(resolveAuthToken(config), "");
  const orgId = sanitizeString(config?.sessionAuth?.orgId, "")
    || sanitizeString(config?.orgId, "");
  if (!authToken || !orgId) {
    return undefined;
  }

  return {
    Authorization: `Bearer ${authToken}`,
    "x-tradeflow-org": orgId
  };
}

function hasUsableAuth(config) {
  return sanitizeString(resolveAuthToken(config), "").length > 0;
}

function buildOfflineQueueContextFingerprint(config) {
  const normalizedSession = normalizeSessionAuth(config?.sessionAuth);
  return JSON.stringify({
    baseUrl: sanitizeString(config?.baseUrl, ""),
    orgId: sanitizeString(config?.orgId, ""),
    sessionAccessToken: sanitizeString(normalizedSession?.accessToken, ""),
    sessionSubject: sanitizeString(normalizedSession?.subject, ""),
    fallbackAuthToken: normalizedSession ? "" : sanitizeString(config?.authToken, "")
  });
}

function maybeRedirectToConfigForSession(error, navigateTo) {
  const status = Number(error?.status);
  const message = sanitizeString(error?.message, "").toLowerCase();
  if (status !== 401) {
    return;
  }

  if (
    message.includes("session")
    || message.includes("sign in again")
    || message.includes("sign-in")
  ) {
    navigateTo(SCREEN.CONFIG);
  }
}

function toQueueSnapshot(value) {
  const operations = Array.isArray(value?.operations) ? value.operations : [];
  return {
    totalCount: Number.isFinite(Number(value?.totalCount)) ? Number(value.totalCount) : operations.length,
    pendingCount: Number.isFinite(Number(value?.pendingCount)) ? Number(value.pendingCount) : 0,
    conflictCount: Number.isFinite(Number(value?.conflictCount)) ? Number(value.conflictCount) : 0,
    nextRetryAt: sanitizeString(value?.nextRetryAt, ""),
    operations
  };
}

function shouldAutoFlushQueue(queueSnapshot) {
  const snapshot = toQueueSnapshot(queueSnapshot);
  if (snapshot.totalCount <= 0 || snapshot.pendingCount <= 0) {
    return false;
  }

  const first = snapshot.operations[0];
  return first?.status === "pending";
}

function resolveQueueRetryDelayMs(nextRetryAt) {
  const parsed = Date.parse(sanitizeString(nextRetryAt, ""));
  if (!Number.isFinite(parsed)) {
    return 500;
  }

  const remaining = parsed - Date.now();
  if (remaining <= 0) {
    return 250;
  }

  return Math.min(remaining, 10000);
}

function buildJobQueueStatus(queueSnapshot, jobId) {
  const resolvedJobId = sanitizeString(jobId, "");
  if (!resolvedJobId) {
    return buildEmptyJobQueueStatus();
  }

  const snapshot = toQueueSnapshot(queueSnapshot);
  let totalCount = 0;
  let pendingCount = 0;
  let conflictCount = 0;
  let latestConflictOperation = null;

  for (const operation of snapshot.operations) {
    if (sanitizeString(operation?.jobId, "") !== resolvedJobId) {
      continue;
    }

    totalCount += 1;
    if (operation?.status === "conflict") {
      conflictCount += 1;
      latestConflictOperation = chooseLatestQueueOperation(latestConflictOperation, operation);
      continue;
    }

    pendingCount += 1;
  }

  const latestConflictError = normalizeQueueErrorMessage(latestConflictOperation?.lastError);
  return {
    totalCount,
    pendingCount,
    conflictCount,
    latestConflictError,
    latestConflictStatus: Number.isFinite(Number(latestConflictOperation?.lastStatus))
      ? Number(latestConflictOperation.lastStatus)
      : 0,
    latestConflictKind: sanitizeString(latestConflictOperation?.kind, ""),
    retryHint: buildQueueRetryHint({ conflictCount, pendingCount })
  };
}

function buildEmptyJobQueueStatus() {
  return {
    totalCount: 0,
    pendingCount: 0,
    conflictCount: 0,
    latestConflictError: "",
    latestConflictStatus: 0,
    latestConflictKind: "",
    retryHint: ""
  };
}

function chooseLatestQueueOperation(left, right) {
  if (!left) {
    return right || null;
  }
  if (!right) {
    return left;
  }

  const leftTimestamp = resolveQueueOperationTimestamp(left);
  const rightTimestamp = resolveQueueOperationTimestamp(right);
  return rightTimestamp >= leftTimestamp ? right : left;
}

function resolveQueueOperationTimestamp(operation) {
  const lastAttemptAt = Date.parse(sanitizeString(operation?.lastAttemptAt, ""));
  if (Number.isFinite(lastAttemptAt)) {
    return lastAttemptAt;
  }

  const queuedAt = Date.parse(sanitizeString(operation?.queuedAt, ""));
  if (Number.isFinite(queuedAt)) {
    return queuedAt;
  }

  return 0;
}

function normalizeQueueErrorMessage(value) {
  const text = sanitizeString(value, "").replace(/\s+/g, " ");
  if (!text) {
    return "";
  }
  if (text.length <= 160) {
    return text;
  }
  return `${text.slice(0, 157)}...`;
}

function buildQueueRetryHint({ conflictCount, pendingCount }) {
  if (Number(conflictCount) > 0) {
    return "Refresh this job, confirm the latest state, then tap Retry Queue.";
  }
  if (Number(pendingCount) > 0) {
    return "Pending updates will retry automatically when the backend is reachable.";
  }
  return "";
}

function resolveScreenErrorTitle(screen) {
  switch (screen) {
    case SCREEN.CONFIG:
      return "Settings failed to load";
    case SCREEN.ONBOARDING:
      return "Onboarding failed to load";
    case SCREEN.DETAIL:
      return "Job details failed to load";
    default:
      return "Jobs failed to load";
  }
}

function LoadingStateScreen({ title, body }) {
  return (
    <SafeAreaView style={styles.loadingScreen}>
      <LoadingState title={title} body={body} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.wash
  },
  loadingScreen: {
    flex: 1,
    backgroundColor: COLORS.wash,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24
  },
  inlineLoader: {
    position: "absolute",
    top: 12,
    right: 12,
    zIndex: 20
  }
});
