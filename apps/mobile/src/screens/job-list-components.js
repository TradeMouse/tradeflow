import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { describeJobSchedule } from "../jobs/scheduling.js";
import { Banner } from "../ui/banner.js";
import { BrandMark } from "../ui/brand-mark.js";
import { EmptyState } from "../ui/empty-state.js";
import { COLORS, RADIUS, SPACING, TYPE } from "../ui/theme.js";

export const JOB_LIST_COLORS = COLORS;

export function JobListFrame({ children }) {
  return <View style={styles.screen}>{children}</View>;
}

/**
 * Field-first hero: brand + Create Job dominant; schedule as one quiet line.
 * Metrics stay out of the first composition (not an ops dashboard).
 */
export function JobListHero({
  dispatchOverview,
  loading,
  creatingJob,
  onCreateJob,
  onOpenConfig
}) {
  const scheduleOverview = describeDispatchOverview(dispatchOverview);
  const scheduleLine = [
    `Today ${scheduleOverview.scheduledTodayCount}`,
    `Upcoming ${scheduleOverview.upcomingCount}`,
    `Unassigned ${scheduleOverview.needsAssignmentCount}`
  ].join(" · ");

  return (
    <View style={styles.heroCard}>
      <View style={styles.brandRow}>
        <BrandMark size={44} />
        <View style={styles.brandCopyWrap}>
          <Text style={styles.brandTitle}>tradeflow</Text>
          <Text style={styles.brandCopy}>Voice-first closeout</Text>
        </View>
      </View>

      <Text style={styles.dispatchSummary}>{scheduleLine}</Text>

      <View style={styles.headerActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={creatingJob ? "Creating job" : "Create job"}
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
          accessibilityRole="button"
          accessibilityLabel="Open settings"
          onPress={onOpenConfig}
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}
        >
          <Text style={styles.secondaryButtonText}>Settings</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function ErrorBanner({ errorText }) {
  if (!errorText) {
    return null;
  }

  // jobsError also carries create-job and offline-queue failures — keep title generic.
  return (
    <Banner tone="warning" title="Something went wrong">
      {errorText}
    </Banner>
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
        <Text style={styles.queueBannerTitle}>Offline queue</Text>
        <Text style={styles.queueBannerText}>
          Pending {pendingQueueCount} · Conflict {conflictQueueCount}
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
        <Banner tone="warning" title={`Sync conflict (${conflictDetail.conflictCount})`} style={styles.cardConflictBanner}>
          {[
            conflictDetail.lastError ? `Last error: ${conflictDetail.lastError}` : null,
            "Open this job, refresh, then tap Retry Queue."
          ]
            .filter(Boolean)
            .join("\n")}
        </Banner>
      ) : null}
    </Pressable>
  );
}

export function DispatchSectionHeader({ title, count }) {
  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionHeaderText}>
        <Text style={styles.sectionHeaderTitle}>{title}</Text>
      </View>
      <Text style={styles.sectionHeaderCount}>{count}</Text>
    </View>
  );
}

export function EmptyJobsState({ creatingJob, loading, onCreateJob }) {
  const actionBusy = Boolean(creatingJob || loading);
  return (
    <EmptyState
      title="No jobs yet"
      body="Create a job to start the voice → estimate → send loop."
      actionLabel={creatingJob ? "Creating..." : "Create Job"}
      actionDisabled={actionBusy}
      onAction={onCreateJob}
    />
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
    case "scheduled":
      return "Scheduled";
    case "in_progress":
      return "In Progress";
    case "completed":
      return "Completed";
    case "needs_follow_up":
      return "Needs Follow Up";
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
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.lg
  },
  heroCard: {
    backgroundColor: COLORS.sidebar,
    borderRadius: RADIUS.default,
    padding: SPACING.md,
    marginBottom: SPACING.sm
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: SPACING.sm
  },
  brandCopyWrap: {
    flex: 1,
    minWidth: 0
  },
  brandTitle: {
    color: COLORS.sidebarText,
    fontSize: TYPE.heading,
    fontWeight: "700"
  },
  brandCopy: {
    color: COLORS.brandCopyOnDark,
    marginTop: 2,
    fontSize: TYPE.caption
  },
  dispatchSummary: {
    color: COLORS.brandCopyOnDark,
    fontSize: TYPE.caption,
    lineHeight: 18,
    marginBottom: SPACING.md
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center"
  },
  primaryButton: {
    flex: 1,
    backgroundColor: COLORS.accent,
    borderRadius: RADIUS.default,
    paddingHorizontal: SPACING.md,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    marginRight: SPACING.xs
  },
  primaryButtonText: {
    color: COLORS.sidebarText,
    fontWeight: "700",
    fontSize: TYPE.body
  },
  secondaryButton: {
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    borderRadius: RADIUS.default,
    paddingHorizontal: SPACING.md,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.sidebarText,
    fontWeight: "700",
    fontSize: TYPE.body
  },
  queueBanner: {
    borderRadius: RADIUS.default,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    marginBottom: SPACING.sm,
    flexDirection: "column"
  },
  queueBannerContent: {
    flex: 1
  },
  queueBannerActions: {
    minWidth: 120,
    alignItems: "flex-start",
    marginTop: SPACING.xs
  },
  queueBannerTitle: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  queueBannerText: {
    color: COLORS.accentDark,
    marginTop: 2,
    fontSize: TYPE.caption
  },
  queueRetryButton: {
    borderRadius: RADIUS.default,
    backgroundColor: COLORS.panel,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs
  },
  queueClearButton: {
    borderRadius: RADIUS.default,
    backgroundColor: COLORS.warningBg,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    marginBottom: SPACING.xs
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
    paddingBottom: SPACING.lg
  },
  card: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RADIUS.default,
    marginBottom: SPACING.xs,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm
  },
  cardPressed: {
    opacity: 0.86
  },
  cardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 4
  },
  cardTitle: {
    color: COLORS.ink,
    fontSize: TYPE.body,
    fontWeight: "700",
    flex: 1,
    marginRight: SPACING.xs
  },
  cardMeta: {
    color: COLORS.muted,
    fontSize: TYPE.caption
  },
  cardScheduleMeta: {
    color: COLORS.accentDark,
    marginTop: 2,
    fontWeight: "600",
    fontSize: TYPE.caption
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: SPACING.xs,
    marginBottom: SPACING.xs,
    paddingHorizontal: SPACING.xxs
  },
  sectionHeaderText: {
    flex: 1,
    paddingRight: SPACING.xs
  },
  sectionHeaderTitle: {
    color: COLORS.ink,
    fontSize: TYPE.body,
    fontWeight: "700"
  },
  sectionHeaderCount: {
    color: COLORS.muted,
    fontSize: TYPE.caption,
    fontWeight: "600"
  },
  cardConflictBanner: {
    marginTop: SPACING.xs,
    marginBottom: 0
  },
  stagePill: {
    borderRadius: RADIUS.tight,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: SPACING.xs,
    paddingVertical: 3
  },
  stagePillText: {
    color: COLORS.accentDark,
    fontSize: TYPE.label,
    fontWeight: "700"
  },
  emptyContent: {
    flexGrow: 1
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
