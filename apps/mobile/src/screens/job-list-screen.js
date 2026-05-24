import React, { useMemo, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View
} from "react-native";

const COLORS = Object.freeze({
  wash: "#eef3ef",
  ink: "#16211d",
  muted: "#66736d",
  line: "#dce4df",
  panel: "#ffffff",
  sidebar: "#17231f",
  sidebarText: "#f7fbf8",
  brandMark: "#e8c067",
  accent: "#0f766e",
  accentDark: "#0b504b",
  accentWash: "#dbece8",
  warningText: "#7a3d06",
  warningBg: "rgba(200, 117, 42, 0.16)"
});

export function JobListScreen({
  jobs,
  loading,
  creatingJob,
  errorText,
  queueStatus,
  retryingOfflineQueue,
  onRefresh,
  onClearAllConflicts,
  onRetryOfflineQueue,
  onSelectJob,
  onOpenConfig,
  onCreateJob
}) {
  const [clearingAllConflicts, setClearingAllConflicts] = useState(false);
  const readyCount = useMemo(
    () => jobs.filter((item) => item?.status === "ready_for_review").length,
    [jobs]
  );
  const pendingQueueCount = Math.max(0, Number(queueStatus?.pendingCount || 0));
  const conflictQueueCount = Math.max(0, Number(queueStatus?.conflictCount || 0));
  const hasQueuedOperations = pendingQueueCount > 0 || conflictQueueCount > 0;
  const queueConflictByJobId = useMemo(
    () => buildQueueConflictByJobId(queueStatus?.operations),
    [queueStatus?.operations]
  );

  async function handleClearAllConflicts() {
    if (!onClearAllConflicts) {
      return;
    }

    setClearingAllConflicts(true);
    try {
      const removedCount = await onClearAllConflicts();
      if (removedCount > 0) {
        const label = removedCount === 1 ? "1 conflict" : `${removedCount} conflicts`;
        Alert.alert("Queue Updated", `Cleared ${label} from the offline queue.`);
        return;
      }

      Alert.alert("Queue Updated", "No conflict entries were found.");
    } finally {
      setClearingAllConflicts(false);
    }
  }

  return (
    <View style={styles.screen}>
      <View style={styles.heroCard}>
        <View style={styles.brandRow}>
          <View style={styles.brandMark}>
            <Text style={styles.brandMarkText}>TF</Text>
          </View>
          <View>
            <Text style={styles.brandTitle}>tradeflow</Text>
            <Text style={styles.brandCopy}>Voice-first closeout</Text>
          </View>
        </View>

        <View style={styles.metricRow}>
          <View style={styles.metricCard}>
            <Text style={styles.metricValue}>{jobs.length}</Text>
            <Text style={styles.metricLabel}>jobs today</Text>
          </View>
          <View style={styles.metricCard}>
            <Text style={styles.metricValue}>{readyCount}</Text>
            <Text style={styles.metricLabel}>ready to send</Text>
          </View>
        </View>

        <View style={styles.headingRow}>
          <View>
            <Text style={styles.eyebrow}>Daily Queue</Text>
            <Text style={styles.title}>Current Jobs</Text>
            <Text style={styles.subtitle}>Open a job or start a new one.</Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              disabled={loading || creatingJob}
              onPress={onCreateJob}
              style={({ pressed }) => [
                styles.primaryButton,
                (loading || creatingJob) && styles.buttonDisabled,
                pressed && styles.buttonPressed
              ]}
            >
              <Text style={styles.primaryButtonText}>
                {creatingJob ? "Creating..." : "Create Job"}
              </Text>
            </Pressable>
            <Pressable
              onPress={onOpenConfig}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}
            >
              <Text style={styles.secondaryButtonText}>Settings</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {errorText ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorText}</Text>
        </View>
      ) : null}
      {hasQueuedOperations ? (
        <View style={styles.queueBanner}>
          <View style={styles.queueBannerContent}>
            <Text style={styles.queueBannerTitle}>Offline queue active</Text>
            <Text style={styles.queueBannerText}>
              Pending {pendingQueueCount} | Conflict {conflictQueueCount}
            </Text>
          </View>
          <View style={styles.queueBannerActions}>
            {conflictQueueCount > 0 ? (
              <Pressable
                disabled={retryingOfflineQueue || clearingAllConflicts}
                onPress={handleClearAllConflicts}
                style={({ pressed }) => [
                  styles.queueClearButton,
                  (retryingOfflineQueue || clearingAllConflicts) && styles.buttonDisabled,
                  pressed && styles.buttonPressed
                ]}
              >
                <Text style={styles.queueClearText}>
                  {clearingAllConflicts ? "Clearing..." : "Clear Conflicts"}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              disabled={retryingOfflineQueue || clearingAllConflicts}
              onPress={() => onRetryOfflineQueue?.()}
              style={({ pressed }) => [
                styles.queueRetryButton,
                (retryingOfflineQueue || clearingAllConflicts) && styles.buttonDisabled,
                pressed && styles.buttonPressed
              ]}
            >
              <Text style={styles.queueRetryText}>
                {retryingOfflineQueue ? "Retrying..." : "Retry Queue"}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <FlatList
        contentContainerStyle={jobs.length === 0 ? styles.emptyContent : styles.listContent}
        data={jobs}
        keyExtractor={(item) => item.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={COLORS.accent} />}
        renderItem={({ item }) => {
          const conflictDetail = queueConflictByJobId[sanitizeString(item?.id, "")];
          const hasConflictDetail = Number(conflictDetail?.conflictCount || 0) > 0;

          return (
            <Pressable
              onPress={() => onSelectJob(item.id)}
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
            >
              <View style={styles.cardTop}>
                <Text style={styles.cardTitle}>{item.customer?.name || "Unnamed customer"}</Text>
                <View style={styles.stagePill}>
                  <Text style={styles.stagePillText}>{toReadableStatus(item.status)}</Text>
                </View>
              </View>
              <Text style={styles.cardMeta}>{item.tradeType || "General service"}</Text>
              {hasConflictDetail ? (
                <View style={styles.cardConflictBanner}>
                  <Text style={styles.cardConflictTitle}>
                    Sync conflict on this job ({conflictDetail.conflictCount})
                  </Text>
                  {conflictDetail.lastError ? (
                    <Text style={styles.cardConflictText}>Last error: {conflictDetail.lastError}</Text>
                  ) : null}
                  <Text style={styles.cardConflictHint}>Open this job, refresh, then tap Retry Queue.</Text>
                </View>
              ) : null}
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>No jobs yet</Text>
            <Text style={styles.emptyCopy}>
              Use Create Job to start the first work order for today.
            </Text>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.wash,
    paddingHorizontal: 16,
    paddingTop: 52
  },
  heroCard: {
    backgroundColor: COLORS.sidebar,
    borderRadius: 14,
    padding: 16,
    marginBottom: 12
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 14
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: COLORS.brandMark,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 10
  },
  brandMarkText: {
    color: COLORS.sidebar,
    fontWeight: "800",
    fontSize: 16
  },
  brandTitle: {
    color: COLORS.sidebarText,
    fontSize: 18,
    fontWeight: "700"
  },
  brandCopy: {
    color: "#b8c5bf",
    marginTop: 1
  },
  metricRow: {
    flexDirection: "row",
    marginBottom: 14
  },
  metricCard: {
    flex: 1,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.16)",
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    paddingVertical: 10,
    paddingHorizontal: 10,
    marginRight: 8
  },
  metricValue: {
    color: COLORS.sidebarText,
    fontSize: 22,
    fontWeight: "700"
  },
  metricLabel: {
    color: "#b8c5bf",
    marginTop: 1
  },
  headingRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start"
  },
  eyebrow: {
    color: "#8ad8d2",
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase",
    marginBottom: 2
  },
  title: {
    color: COLORS.sidebarText,
    fontSize: 24,
    fontWeight: "700"
  },
  subtitle: {
    color: "#b8c5bf",
    marginTop: 1
  },
  headerActions: {
    marginLeft: 12,
    alignItems: "flex-end"
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 8
  },
  primaryButtonText: {
    color: "#ffffff",
    fontWeight: "700"
  },
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  errorBanner: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d59b5f",
    backgroundColor: COLORS.warningBg,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10
  },
  errorText: {
    color: COLORS.warningText
  },
  queueBanner: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#8bb8b1",
    backgroundColor: "rgba(15, 118, 110, 0.11)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  queueBannerContent: {
    flex: 1,
    marginRight: 12
  },
  queueBannerActions: {
    minWidth: 120,
    alignItems: "stretch"
  },
  queueBannerTitle: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  queueBannerText: {
    color: COLORS.accentDark,
    marginTop: 2
  },
  queueRetryButton: {
    borderRadius: 8,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  queueClearButton: {
    borderRadius: 8,
    backgroundColor: "rgba(200, 117, 42, 0.2)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8
  },
  queueRetryText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  queueClearText: {
    color: COLORS.warningText,
    fontWeight: "700"
  },
  listContent: {
    paddingBottom: 24
  },
  card: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 10,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 12
  },
  cardPressed: {
    opacity: 0.86
  },
  cardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 6
  },
  cardTitle: {
    color: COLORS.ink,
    fontSize: 17,
    fontWeight: "700",
    flex: 1,
    marginRight: 8
  },
  cardMeta: {
    color: COLORS.muted
  },
  cardConflictBanner: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d59b5f",
    backgroundColor: COLORS.warningBg,
    marginTop: 8,
    paddingHorizontal: 8,
    paddingVertical: 7
  },
  cardConflictTitle: {
    color: COLORS.warningText,
    fontWeight: "700"
  },
  cardConflictText: {
    color: COLORS.warningText,
    marginTop: 2
  },
  cardConflictHint: {
    color: COLORS.warningText,
    marginTop: 4,
    fontSize: 12
  },
  stagePill: {
    borderRadius: 999,
    backgroundColor: COLORS.accentDark,
    paddingHorizontal: 10,
    paddingVertical: 4
  },
  stagePillText: {
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "700"
  },
  emptyContent: {
    flexGrow: 1
  },
  emptyState: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.line,
    backgroundColor: "#fbfdfc",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
    marginBottom: 24
  },
  emptyTitle: {
    color: COLORS.ink,
    fontSize: 18,
    fontWeight: "700"
  },
  emptyCopy: {
    color: COLORS.muted,
    marginTop: 8,
    textAlign: "center"
  },
  buttonDisabled: {
    opacity: 0.5
  },
  buttonPressed: {
    opacity: 0.85
  }
});

function toReadableStatus(status) {
  switch (status) {
    case "draft":
      return "Draft";
    case "recording_added":
      return "Voice Added";
    case "transcribing":
      return "Transcribing";
    case "extracting":
      return "Building Draft";
    case "ready_for_review":
      return "Ready to Send";
    case "approved":
      return "Sent";
    default:
      return "In Progress";
  }
}

function buildQueueConflictByJobId(operations) {
  const items = Array.isArray(operations) ? operations : [];
  const byJobId = Object.create(null);

  for (const operation of items) {
    if (sanitizeString(operation?.status, "") !== "conflict") {
      continue;
    }

    const jobId = sanitizeString(operation?.jobId, "");
    if (!jobId) {
      continue;
    }

    if (!byJobId[jobId]) {
      byJobId[jobId] = {
        conflictCount: 0,
        lastError: "",
        _latestTimestamp: 0
      };
    }

    const entry = byJobId[jobId];
    entry.conflictCount += 1;

    const timestamp = resolveQueueTimestamp(operation);
    if (timestamp >= entry._latestTimestamp) {
      entry._latestTimestamp = timestamp;
      entry.lastError = normalizeErrorMessage(operation?.lastError);
    }
  }

  for (const jobId of Object.keys(byJobId)) {
    delete byJobId[jobId]._latestTimestamp;
  }

  return byJobId;
}

function resolveQueueTimestamp(operation) {
  const attempted = Date.parse(sanitizeString(operation?.lastAttemptAt, ""));
  if (Number.isFinite(attempted)) {
    return attempted;
  }
  const queued = Date.parse(sanitizeString(operation?.queuedAt, ""));
  if (Number.isFinite(queued)) {
    return queued;
  }
  return 0;
}

function normalizeErrorMessage(value) {
  const text = sanitizeString(value, "").replace(/\s+/g, " ");
  if (!text) {
    return "";
  }
  if (text.length <= 140) {
    return text;
  }
  return `${text.slice(0, 137)}...`;
}

function sanitizeString(value, fallback = "") {
  if (typeof value !== "string") {
    return fallback;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
