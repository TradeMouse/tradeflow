import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, SafeAreaView, StyleSheet, Text, View } from "react-native";
import { createTradeflowClient } from "./src/api/tradeflow-client";
import { BackendConfigScreen } from "./src/screens/backend-config-screen";
import { JobDetailScreen } from "./src/screens/job-detail-screen";
import { JobListScreen } from "./src/screens/job-list-screen";
import { loadBackendConfig, saveBackendConfig } from "./src/storage/backend-config-store";

const SCREEN = Object.freeze({
  CONFIG: "config",
  JOBS: "jobs",
  DETAIL: "detail"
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

  const client = useMemo(
    () => (backendConfig ? createTradeflowClient(backendConfig) : null),
    [backendConfig]
  );

  useEffect(() => {
    let active = true;

    (async () => {
      const config = await loadBackendConfig();
      if (!active) {
        return;
      }

      setBackendConfig(config);
      setBootstrapping(false);
    })();

    return () => {
      active = false;
    };
  }, []);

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
      setJobsError(error?.message || "Failed to fetch jobs.");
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

    try {
      const payload = await client.getJob(jobId);
      if (!payload?.job) {
        throw new Error("Job not found.");
      }

      setSelectedJob(payload.job);
      setScreen(SCREEN.DETAIL);
    } catch (error) {
      setDetailError(error?.message || "Failed to fetch job detail.");
      Alert.alert("Job Detail", error?.message || "Failed to fetch job detail.");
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
      setDetailError(error?.message || "Failed to refresh job detail.");
    } finally {
      setDetailLoading(false);
    }
  }, [client, selectedJob?.id]);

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
      Alert.alert("Approved", "Job approved and send action recorded.");
    } catch (error) {
      if (error?.approvedJob) {
        setSelectedJob(error.approvedJob);
        setJobs((previous) =>
          previous.map((item) => (item.id === error.approvedJob.id ? error.approvedJob : item))
        );
      }

      const message = error?.approvedJob
        ? `Job approved, but send failed: ${error?.message || "unknown error"}`
        : (error?.message || "Approve/send request failed.");
      setDetailError(message);
      Alert.alert("Approve + Send", message);
    } finally {
      setApproveLoading(false);
    }
  }, [client]);

  const handleSaveConfig = useCallback(async (value) => {
    setSavingConfig(true);

    try {
      const saved = await saveBackendConfig(value);
      setBackendConfig(saved);
      setScreen(SCREEN.JOBS);
    } finally {
      setSavingConfig(false);
    }
  }, []);

  if (bootstrapping || !backendConfig) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <ActivityIndicator color="#22c55e" size="large" />
        <Text style={styles.loadingText}>Loading Tradeflow mobile configuration...</Text>
      </SafeAreaView>
    );
  }

  if (screen === SCREEN.CONFIG) {
    return (
      <BackendConfigScreen
        initialConfig={backendConfig}
        onSave={handleSaveConfig}
        saving={savingConfig}
      />
    );
  }

  if (screen === SCREEN.DETAIL && selectedJob) {
    if (detailLoading) {
      return (
        <SafeAreaView style={styles.loadingScreen}>
          <ActivityIndicator color="#22c55e" size="large" />
          <Text style={styles.loadingText}>Loading job details...</Text>
        </SafeAreaView>
      );
    }

    return (
      <JobDetailScreen
        approving={approveLoading}
        errorText={detailError}
        job={selectedJob}
        onApprove={handleApproveAndSend}
        onBack={() => setScreen(SCREEN.JOBS)}
        onOpenConfig={() => setScreen(SCREEN.CONFIG)}
        onRefresh={refreshSelectedJob}
      />
    );
  }

  return (
    <View style={styles.screen}>
      {detailLoading ? (
        <View style={styles.inlineLoader}>
          <ActivityIndicator color="#22c55e" size="small" />
          <Text style={styles.inlineLoaderText}>Loading...</Text>
        </View>
      ) : null}
      <JobListScreen
        errorText={jobsError}
        jobs={jobs}
        loading={jobsLoading}
        onOpenConfig={() => setScreen(SCREEN.CONFIG)}
        onRefresh={refreshJobs}
        onSelectJob={openJobDetail}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#0b1020"
  },
  loadingScreen: {
    flex: 1,
    backgroundColor: "#0b1020",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24
  },
  loadingText: {
    color: "#e2e8f0",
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
    backgroundColor: "#0f172a",
    borderColor: "#334155",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  inlineLoaderText: {
    color: "#e2e8f0",
    marginLeft: 8
  }
});
