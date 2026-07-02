import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { describeJobSchedule } from "../jobs/scheduling.js";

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

export const JOB_LIST_COLORS = COLORS;

export function JobListFrame({ children }) {
  return <View style={styles.screen}>{children}</View>;
}

export function JobListHero({
  jobCount,
  readyCount,
  dispatchOverview,
  loading,
  creatingJob,
  onCreateJob,
  onOpenConfig
}) {
  const scheduleOverview = describeDispatchOverview(dispatchOverview);

  return (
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
          <Text style={styles.metricValue}>{jobCount}</Text>
          <Text style={styles.metricLabel}>jobs today</Text>
        </View>
        <View style={styles.metricCard}>
          <Text style={styles.metricValue}>{readyCount}</Text>
          <Text style={styles.metricLabel}>ready to send</Text>
        </View>
      </View>

      <View style={styles.dispatchRow}>
        <View style={styles.dispatchChip}>
          <Text style={styles.dispatchChipValue}>{scheduleOverview.scheduledTodayCount}</Text>
          <Text style={styles.dispatchChipLabel}>scheduled today</Text>
        </View>
        <View style={styles.dispatchChip}>
          <Text style={styles.dispatchChipValue}>{scheduleOverview.upcomingCount}</Text>
          <Text style={styles.dispatchChipLabel}>upcoming</Text>
        </View>
        <View style={styles.dispatchChip}>
          <Text style={styles.dispatchChipValue}>{scheduleOverview.needsAssignmentCount}</Text>
          <Text style={styles.dispatchChipLabel}>needs assignment</Text>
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
  );
}

export function ErrorBanner({ errorText }) {
  if (!errorText) {
    return null;
  }

  return (
    <View style={styles.errorBanner}>
      <Text style={styles.errorText}>{errorText}</Text>
    </View>
  );
}

export function QueueStatusBanner({
  pendingQueueCount,
  conflictQueueCount,
  retryingOfflineQueue,
  clearingAllConflicts,
  onClearAllConflicts,
  onRetryOfflineQueue
}) {
  return (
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
            onPress={onClearAllConflicts}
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
          onPress={onRetryOfflineQueue}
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
  );
}

export function JobCard({ job, conflictDetail, onPress }) {
  const hasConflictDetail = Number(conflictDetail?.conflictCount || 0) > 0;
  const schedule = describeJobSchedule(job);

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
    >
      <View style={styles.cardTop}>
        <Text style={styles.cardTitle}>{job.customer?.name || "Unnamed customer"}</Text>
        <View style={styles.stagePill}>
          <Text style={styles.stagePillText}>{toReadableStatus(job.status)}</Text>
        </View>
      </View>
      <Text style={styles.cardMeta}>{job.tradeType || "General service"}</Text>
      <Text style={styles.cardScheduleMeta}>{schedule.label}</Text>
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
}

export function DispatchSectionHeader({ title, count }) {
  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionHeaderText}>
        <Text style={styles.sectionHeaderTitle}>{title}</Text>
        <Text style={styles.sectionHeaderSubtitle}>Grouped by schedule date</Text>
      </View>
      <View style={styles.sectionHeaderBadge}>
        <Text style={styles.sectionHeaderBadgeText}>{count}</Text>
      </View>
    </View>
  );
}

export function EmptyJobsState() {
  return (
    <View style={styles.emptyState}>
      <Text style={styles.emptyTitle}>No jobs yet</Text>
      <Text style={styles.emptyCopy}>
        Use Create Job to start the first work order for today.
      </Text>
    </View>
  );
}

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
    case "customer_signed_off":
      return "Customer Signed Off";
    default:
      return "In Progress";
  }
}

function describeDispatchOverview(dispatchOverview) {
  const overview = dispatchOverview && typeof dispatchOverview === "object" ? dispatchOverview : {};
  return {
    scheduledTodayCount: Math.max(0, Number(overview.scheduledTodayCount || 0)),
    upcomingCount: Math.max(0, Number(overview.upcomingCount || 0)),
    needsAssignmentCount: Math.max(0, Number(overview.needsAssignmentCount || 0))
  };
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
  dispatchRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 14
  },
  dispatchChip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.16)",
    backgroundColor: "rgba(255, 255, 255, 0.05)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginRight: 8,
    marginBottom: 8,
    minWidth: 104
  },
  dispatchChipValue: {
    color: COLORS.sidebarText,
    fontSize: 16,
    fontWeight: "800"
  },
  dispatchChipLabel: {
    color: "#b8c5bf",
    fontSize: 11,
    marginTop: 1,
    textTransform: "uppercase"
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
  cardScheduleMeta: {
    color: COLORS.accentDark,
    marginTop: 4,
    fontWeight: "600"
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 4,
    marginBottom: 8,
    paddingHorizontal: 4
  },
  sectionHeaderText: {
    flex: 1,
    paddingRight: 8
  },
  sectionHeaderTitle: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: "700"
  },
  sectionHeaderSubtitle: {
    color: COLORS.muted,
    marginTop: 1,
    fontSize: 12
  },
  sectionHeaderBadge: {
    borderRadius: 999,
    backgroundColor: COLORS.accentWash,
    minWidth: 32,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignItems: "center"
  },
  sectionHeaderBadgeText: {
    color: COLORS.accentDark,
    fontWeight: "800"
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

export const JOB_LIST_CONTENT_STYLES = Object.freeze({
  list: styles.listContent,
  empty: styles.emptyContent
});
