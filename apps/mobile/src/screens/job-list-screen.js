import React, { useMemo, useState } from "react";
import { Alert, RefreshControl, SectionList } from "react-native";
import {
  EmptyJobsState,
  ErrorBanner,
  DispatchSectionHeader,
  JobCard,
  JobListFrame,
  JobListHero,
  JOB_LIST_COLORS,
  JOB_LIST_CONTENT_STYLES,
  QueueStatusBanner
} from "./job-list-components";
import { buildDispatchOverview, buildDispatchSections, formatScheduleDateKey } from "../jobs/scheduling.js";
import { sanitizeString } from "../utils/sanitize.js";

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
  const jobsTodayCount = useMemo(() => {
    const todayKey = formatScheduleDateKey(new Date());
    return jobs.filter((item) => formatScheduleDateKey(item?.createdAt) === todayKey).length;
  }, [jobs]);
  const dispatchOverview = useMemo(() => buildDispatchOverview(jobs), [jobs]);
  const dispatchSections = useMemo(() => buildDispatchSections(jobs), [jobs]);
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
    <JobListFrame>
      <SectionList
        contentContainerStyle={jobs.length === 0 ? JOB_LIST_CONTENT_STYLES.empty : JOB_LIST_CONTENT_STYLES.list}
        sections={dispatchSections}
        keyExtractor={(item) => item.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={JOB_LIST_COLORS.accent} />}
        renderItem={({ item }) => (
          <JobCard
            job={item}
            conflictDetail={queueConflictByJobId[sanitizeString(item?.id, "")]}
            onPress={() => onSelectJob(item.id)}
          />
        )}
        renderSectionHeader={({ section }) => (
          <DispatchSectionHeader title={section.title} count={section.count} />
        )}
        ListHeaderComponent={
          <>
            <JobListHero
              jobCount={jobsTodayCount}
              readyCount={readyCount}
              dispatchOverview={dispatchOverview}
              loading={loading}
              creatingJob={creatingJob}
              onCreateJob={onCreateJob}
              onOpenConfig={onOpenConfig}
            />

            <ErrorBanner errorText={errorText} />
            {hasQueuedOperations ? (
              <QueueStatusBanner
                pendingQueueCount={pendingQueueCount}
                conflictQueueCount={conflictQueueCount}
                retryingOfflineQueue={retryingOfflineQueue}
                clearingAllConflicts={clearingAllConflicts}
                onClearAllConflicts={handleClearAllConflicts}
                onRetryOfflineQueue={() => onRetryOfflineQueue?.()}
              />
            ) : null}
          </>
        }
        ListEmptyComponent={<EmptyJobsState />}
        stickySectionHeadersEnabled={false}
      />
    </JobListFrame>
  );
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
