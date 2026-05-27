import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, SafeAreaView, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createTradeflowClient } from "./src/api/tradeflow-client";
import { buildQuickDraftJob } from "./src/jobs/create-job-draft";
import { BackendConfigScreen } from "./src/screens/backend-config-screen";
import { JobDetailScreen } from "./src/screens/job-detail-screen";
import { JobListScreen } from "./src/screens/job-list-screen";
import { loadBackendConfig, resolveAuthToken, saveBackendConfig } from "./src/storage/backend-config-store";
import { classifyOfflineSyncError, createOfflineOperationQueue } from "./src/sync/offline-operation-queue";
import { logUiError, toUserFacingErrorMessage } from "./src/ui/user-facing-error";

const SCREEN = Object.freeze({
  CONFIG: "config",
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

export default function App() {
  const [screen, setScreen] = useState(SCREEN.JOBS);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [backendConfig, setBackendConfig] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState("");
  const [selectedJob, setSelectedJob] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [approveLoading, setApproveLoading] = useState(false);
  const [captureProcessing, setCaptureProcessing] = useState(false);
  const [captureStatusText, setCaptureStatusText] = useState("");
  const [captureResultText, setCaptureResultText] = useState("");
  const [creatingJob, setCreatingJob] = useState(false);
  const [savingJobDetails, setSavingJobDetails] = useState(false);
  const [offlineQueueSnapshot, setOfflineQueueSnapshot] = useState(() => ({
    ...EMPTY_QUEUE_SNAPSHOT
  }));
  const [offlineQueueFlushing, setOfflineQueueFlushing] = useState(false);
  const [offlineQueueContextSyncing, setOfflineQueueContextSyncing] = useState(false);
  const backendConfigRef = useRef(null);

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

  useEffect(() => {
    backendConfigRef.current = backendConfig;
  }, [backendConfig]);

  const handleSessionAuthChanged = useCallback(async (nextSessionAuth) => {
    const normalizedSessionAuth = normalizeSessionAuth(nextSessionAuth);
    const currentConfig = backendConfigRef.current;
    if (currentConfig) {
      if (!sessionAuthEquals(currentConfig.sessionAuth, normalizedSessionAuth)) {
        const nextConfig = {
          ...currentConfig,
          sessionAuth: normalizedSessionAuth
        };

        await syncOfflineQueueContext(nextConfig);
        backendConfigRef.current = nextConfig;
        setBackendConfig(nextConfig);

        void saveBackendConfig(nextConfig).catch((error) => {
          logUiError("session_sync", error);
        });
      }
    }

    if (!normalizedSessionAuth) {
      setScreen(SCREEN.CONFIG);
    }
  }, [syncOfflineQueueContext]);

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
      const config = await loadBackendConfig();
      if (!active) {
        return;
      }

      await syncOfflineQueueContext(config);
      if (!active) {
        return;
      }

      backendConfigRef.current = config;
      setBackendConfig(config);
      if (!hasUsableAuth(config)) {
        setScreen(SCREEN.CONFIG);
      }
      setBootstrapping(false);
    })();

    return () => {
      active = false;
    };
  }, [syncOfflineQueueContext]);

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

  const refreshJobs = useCallback(async () => {
    if (!client) {
      return;
    }

    setJobsLoading(true);
    setJobsError("");

    try {
      const data = await client.listJobs();
      const sorted = data.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      setJobs(sorted);
    } catch (error) {
      logUiError("jobs_list", error);
      setJobsError(toUserFacingErrorMessage(error, { context: "jobs_list" }));
      maybeRedirectToConfigForSession(error, setScreen);
    } finally {
      setJobsLoading(false);
    }
  }, [client]);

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

    setDetailLoading(true);
    setDetailError("");
    setCaptureResultText("");
    setCaptureStatusText("");

    try {
      const payload = await client.getJob(jobId);
      if (!payload?.job) {
        throw new Error("Job not found.");
      }

      setSelectedJob(payload.job);
      setScreen(SCREEN.DETAIL);
    } catch (error) {
      logUiError("job_detail", error);
      const message = toUserFacingErrorMessage(error, { context: "job_detail" });
      setDetailError(message);
      Alert.alert("Can't Open Job", message);
      maybeRedirectToConfigForSession(error, setScreen);
    } finally {
      setDetailLoading(false);
    }
  }, [client]);

  const refreshSelectedJob = useCallback(async () => {
    if (!client || !selectedJob?.id) {
      return;
    }

    setDetailLoading(true);
    setDetailError("");

    try {
      const payload = await client.getJob(selectedJob.id);
      if (!payload?.job) {
        throw new Error("Job not found.");
      }

      setSelectedJob(payload.job);
      setJobs((previous) => previous.map((item) => (item.id === payload.job.id ? payload.job : item)));
    } catch (error) {
      logUiError("job_refresh", error);
      setDetailError(toUserFacingErrorMessage(error, { context: "job_refresh" }));
      maybeRedirectToConfigForSession(error, setScreen);
    } finally {
      setDetailLoading(false);
    }
  }, [client, selectedJob?.id]);

  const handleProcessVoiceCapture = useCallback(async ({ job, uri, mimeType, durationMillis }) => {
    const jobForProcessing = job && job.id ? job : selectedJob;
    if (!client || !jobForProcessing?.id || !uri) {
      return;
    }

    setCaptureProcessing(true);
    setCaptureStatusText("Processing voice note...");
    setCaptureResultText("");
    setDetailError("");

    try {
      const audioBase64 = await readFileUriAsBase64(uri);
      const result = await client.processCapturedJob(jobForProcessing, {
        transcript: `Mobile voice note captured (${formatDuration(durationMillis)}).`,
        audioBase64,
        mimeType: sanitizeString(mimeType, "audio/mp4") || "audio/mp4"
      });

      if (!result?.job) {
        throw new Error("Backend did not return job after capture processing.");
      }

      upsertJobInState(result.job);
      setCaptureResultText("Voice note processed. Your job draft has been updated.");
      setCaptureStatusText("");
    } catch (error) {
      logUiError("voice_capture", error);
      const message = toUserFacingErrorMessage(error, { context: "voice_capture" });
      setCaptureStatusText("");
      setDetailError(message);
      Alert.alert("Voice Note", message);
      maybeRedirectToConfigForSession(error, setScreen);
    } finally {
      setCaptureProcessing(false);
    }
  }, [client, selectedJob, upsertJobInState]);

  const handleAttachPhoto = useCallback(async ({ uri, width, height }) => {
    if (!client || !selectedJob?.id || !uri) {
      return;
    }

    setCaptureProcessing(true);
    setCaptureStatusText("Uploading photo...");
    setCaptureResultText("");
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

      if (!payload?.job) {
        throw new Error("Backend did not return job after photo save.");
      }

      upsertJobInState(payload.job);
      setCaptureStatusText("");
      setCaptureResultText("Photo added to this job.");
    } catch (error) {
      logUiError("photo_capture", error);
      const message = toUserFacingErrorMessage(error, { context: "photo_capture" });
      setCaptureStatusText("");
      setDetailError(message);
      Alert.alert("Photo", message);
      maybeRedirectToConfigForSession(error, setScreen);
    } finally {
      setCaptureProcessing(false);
    }
  }, [client, selectedJob, upsertJobInState]);

  const handleApproveAndSend = useCallback(async (job, customerMessage) => {
    if (!client) {
      return;
    }

    setApproveLoading(true);
    setDetailError("");

    try {
      const payload = await client.approveAndSend(job, customerMessage);
      if (!payload?.job) {
        throw new Error("Missing job payload from backend.");
      }

      setSelectedJob(payload.job);
      setJobs((previous) => previous.map((item) => (item.id === payload.job.id ? payload.job : item)));
      Alert.alert("Job Sent", "Estimate sent and recorded.");
    } catch (error) {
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
      maybeRedirectToConfigForSession(error, setScreen);
    } finally {
      setApproveLoading(false);
    }
  }, [client, queueOperationFromFailure]);

  const handleSaveJobChanges = useCallback(async (job) => {
    if (!client || !job?.id) {
      return false;
    }

    setSavingJobDetails(true);
    setDetailError("");
    setCaptureResultText("");

    try {
      const payload = await client.saveJob(job);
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
      maybeRedirectToConfigForSession(error, setScreen);
      return false;
    } finally {
      setSavingJobDetails(false);
    }
  }, [client, queueOperationFromFailure, upsertJobInState]);

  const handleSaveConfig = useCallback(async (value) => {
    setSavingConfig(true);

    try {
      const saved = await saveBackendConfig(value);
      await syncOfflineQueueContext(saved);
      backendConfigRef.current = saved;
      setBackendConfig(saved);
      setScreen(SCREEN.JOBS);
    } finally {
      setSavingConfig(false);
    }
  }, [syncOfflineQueueContext]);

  const handleValidateConnection = useCallback(async (value) => {
    try {
      const probeClient = createTradeflowClient(value);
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

  const handleSessionSignIn = useCallback(async (value) => {
    try {
      const probeClient = createTradeflowClient(value);
      const result = await probeClient.signInWithAccessCode({
        accessCode: value?.authToken,
        orgId: value?.orgId
      });

      return {
        ok: true,
        message: "Session sign-in succeeded. You can save and continue.",
        sessionAuth: result?.sessionAuth || null
      };
    } catch (error) {
      logUiError("config_sign_in", error);
      return {
        ok: false,
        message: toUserFacingErrorMessage(error, { context: "config_validate" })
      };
    }
  }, []);

  const handleSessionSignOut = useCallback(async (value) => {
    const nextConfig = {
      ...(value || backendConfig || {}),
      sessionAuth: null
    };

    await syncOfflineQueueContext(nextConfig);
    await saveBackendConfig(nextConfig);
    backendConfigRef.current = nextConfig;
    setBackendConfig(nextConfig);
    return { ok: true };
  }, [backendConfig, syncOfflineQueueContext]);

  const createDraftJob = useCallback(async (jobDraft, context = "create_job") => {
    if (!client) {
      return false;
    }

    setCreatingJob(true);
    setJobsError("");

    try {
      const payload = await client.saveJob(jobDraft);
      if (!payload?.job) {
        throw new Error("Backend did not return created draft job.");
      }

      upsertJobInState(payload.job);
      setSelectedJob(payload.job);
      setDetailError("");
      setCaptureStatusText("");
      setCaptureResultText("");
      setScreen(SCREEN.DETAIL);
      return true;
    } catch (error) {
      logUiError(context, error);
      const queued = await queueOperationFromFailure({
        kind: "save",
        job: jobDraft,
        error
      });

      if (queued.classification?.type === "transient") {
        const queueMessage = "Draft queued for retry. You can keep editing and it will sync when connectivity stabilizes.";
        upsertJobInState(jobDraft);
        setSelectedJob(jobDraft);
        setDetailError("");
        setCaptureStatusText("");
        setCaptureResultText(queueMessage);
        setJobsError(queueMessage);
        setScreen(SCREEN.DETAIL);
        Alert.alert("Create Job", queueMessage);
        return true;
      }

      if (queued.classification?.type === "conflict") {
        const queueMessage = "Draft save conflict detected. Refresh this job, then tap Retry Queue after resolving differences.";
        upsertJobInState(jobDraft);
        setSelectedJob(jobDraft);
        setCaptureStatusText("");
        setCaptureResultText("");
        setDetailError(queueMessage);
        setJobsError(queueMessage);
        setScreen(SCREEN.DETAIL);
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
  }, [client, queueOperationFromFailure, upsertJobInState]);

  const handleCreateQuickDraft = useCallback(() => {
    const draft = buildQuickDraftJob();
    return createDraftJob(draft, "create_job_quick");
  }, [createDraftJob]);

  const handleStartCreateJob = useCallback(() => {
    setJobsError("");
    return handleCreateQuickDraft();
  }, [handleCreateQuickDraft]);

  const selectedJobQueueStatus = useMemo(
    () => buildJobQueueStatus(offlineQueueSnapshot, selectedJob?.id),
    [offlineQueueSnapshot, selectedJob?.id]
  );

  if (bootstrapping || !backendConfig) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <ActivityIndicator color="#0f766e" size="large" />
        <Text style={styles.loadingText}>Loading Tradeflow...</Text>
      </SafeAreaView>
    );
  }

  if (screen === SCREEN.CONFIG) {
    return (
      <BackendConfigScreen
        initialConfig={backendConfig}
        onSignIn={handleSessionSignIn}
        onSignOut={handleSessionSignOut}
        onValidateConnection={handleValidateConnection}
        onSave={handleSaveConfig}
        saving={savingConfig}
      />
    );
  }

  if (screen === SCREEN.DETAIL && selectedJob) {
    if (detailLoading) {
      return (
        <SafeAreaView style={styles.loadingScreen}>
          <ActivityIndicator color="#0f766e" size="large" />
          <Text style={styles.loadingText}>Loading job...</Text>
        </SafeAreaView>
      );
    }

    return (
      <JobDetailScreen
        approving={approveLoading}
        captureResultText={captureResultText}
        captureStatusText={captureStatusText}
        errorText={detailError}
        job={selectedJob}
        mediaBaseUrl={backendConfig?.baseUrl}
        mediaHeaders={buildMediaRequestHeaders(backendConfig)}
        onAddPhoto={handleAttachPhoto}
        onApprove={handleApproveAndSend}
        onBack={() => setScreen(SCREEN.JOBS)}
        onOpenConfig={() => setScreen(SCREEN.CONFIG)}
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
  }

  return (
    <View style={styles.screen}>
      {detailLoading ? (
        <View style={styles.inlineLoader}>
          <ActivityIndicator color="#0f766e" size="small" />
          <Text style={styles.inlineLoaderText}>Loading...</Text>
        </View>
      ) : null}
      <JobListScreen
        creatingJob={creatingJob}
        errorText={jobsError}
        jobs={jobs}
        loading={jobsLoading}
        onCreateJob={handleStartCreateJob}
        onClearAllConflicts={handleClearAllConflicts}
        onOpenConfig={() => setScreen(SCREEN.CONFIG)}
        onRefresh={refreshJobs}
        onRetryOfflineQueue={handleRetryOfflineQueue}
        onSelectJob={openJobDetail}
        queueStatus={offlineQueueSnapshot}
        retryingOfflineQueue={offlineQueueFlushing}
      />
    </View>
  );
}

async function readFileUriAsBase64(uri, { readError, encodeError } = {}) {
  const response = await fetch(uri);
  if (!response.ok) {
    throw new Error(sanitizeString(readError, "Could not read file from device."));
  }

  const blob = await response.blob();
  return blobToBase64(blob, encodeError);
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

function blobToBase64(blob, errorMessage) {
  const message = sanitizeString(errorMessage, "Could not encode captured file.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => reject(new Error(message));
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error(message));
        return;
      }

      const marker = result.indexOf(",");
      resolve(marker === -1 ? result : result.slice(marker + 1));
    };

    reader.readAsDataURL(blob);
  });
}

function sanitizeString(value, fallback = "") {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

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
  const orgId = sanitizeString(config?.orgId, "");
  if (!authToken || !orgId) {
    return undefined;
  }

  return {
    Authorization: `Bearer ${authToken}`,
    "x-tradeflow-org": orgId
  };
}

function normalizeSessionAuth(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const accessToken = sanitizeString(value.accessToken, "");
  if (!accessToken) {
    return null;
  }

  const normalized = {
    accessToken
  };

  for (const field of ["refreshToken", "expiresAt", "issuedAt", "subject", "tokenType"]) {
    const fieldValue = sanitizeString(value[field], "");
    if (fieldValue) {
      normalized[field] = fieldValue;
    }
  }

  return normalized;
}

function sessionAuthEquals(left, right) {
  const leftSession = normalizeSessionAuth(left);
  const rightSession = normalizeSessionAuth(right);

  if (!leftSession && !rightSession) {
    return true;
  }
  if (!leftSession || !rightSession) {
    return false;
  }

  const fields = ["accessToken", "refreshToken", "expiresAt", "issuedAt", "subject", "tokenType"];
  for (const field of fields) {
    if (sanitizeString(leftSession[field], "") !== sanitizeString(rightSession[field], "")) {
      return false;
    }
  }

  return true;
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

function maybeRedirectToConfigForSession(error, setScreen) {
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
    setScreen(SCREEN.CONFIG);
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

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#eef3ef"
  },
  loadingScreen: {
    flex: 1,
    backgroundColor: "#eef3ef",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24
  },
  loadingText: {
    color: "#16211d",
    marginTop: 12,
    textAlign: "center"
  },
  inlineLoader: {
    position: "absolute",
    top: 12,
    right: 12,
    zIndex: 20,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderColor: "#dce4df",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  inlineLoaderText: {
    color: "#16211d",
    marginLeft: 8
  }
});
