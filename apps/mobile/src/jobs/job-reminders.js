const COMPLETED_STATUSES = new Set(["completed"]);
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const UPCOMING_REMINDER_HOUR = 8;
const UNSENT_REMINDER_PREFIX = "unsent:";
const UPCOMING_REMINDER_PREFIX = "upcoming:";

export {
  buildUpcomingJobReminder,
  buildUnsentEstimateReminder,
  createExpoNotificationClient,
  syncJobReminders
};

function buildUpcomingJobReminder({ job, now = new Date() } = {}) {
  if (!job || typeof job !== "object") {
    return null;
  }

  const jobId = sanitizeId(job.id);
  if (!jobId) {
    return null;
  }

  if (COMPLETED_STATUSES.has(String(job.status || ""))) {
    return null;
  }

  const scheduledFor = normalizeScheduleDate(job.scheduledFor);
  if (!scheduledFor) {
    return null;
  }

  const triggerAt = scheduleDateAtHour(scheduledFor, UPCOMING_REMINDER_HOUR);
  if (!triggerAt || triggerAt.getTime() <= toDate(now).getTime()) {
    return null;
  }

  const customerName = sanitizeText(job.customer?.name) || "Customer";

  return {
    identifier: `${UPCOMING_REMINDER_PREFIX}${jobId}`,
    kind: "upcoming_job",
    jobId,
    scheduledFor,
    triggerAt: triggerAt.toISOString(),
    content: {
      title: "Upcoming job",
      body: `${customerName} is scheduled for ${scheduledFor}.`,
      data: {
        kind: "upcoming_job",
        jobId,
        scheduledFor
      }
    }
  };
}

function buildUnsentEstimateReminder({ job, now = new Date() } = {}) {
  if (!job || typeof job !== "object") {
    return null;
  }

  if (String(job.status || "") !== "ready_for_review") {
    return null;
  }

  const jobId = sanitizeId(job.id);
  if (!jobId) {
    return null;
  }

  const readyAtMs = resolveReadyTimestampMs(job);
  if (!Number.isFinite(readyAtMs)) {
    return null;
  }

  const current = toDate(now);
  const ageMs = current.getTime() - readyAtMs;
  if (ageMs < MS_PER_DAY) {
    return null;
  }

  const triggerCandidate = new Date(readyAtMs + MS_PER_DAY);
  const triggerAt = triggerCandidate.getTime() > current.getTime()
    ? triggerCandidate
    : new Date(current.getTime() + 60_000);

  const customerName = sanitizeText(job.customer?.name) || "Customer";

  return {
    identifier: `${UNSENT_REMINDER_PREFIX}${jobId}`,
    kind: "unsent_estimate",
    jobId,
    triggerAt: triggerAt.toISOString(),
    content: {
      title: "Unsent estimate",
      body: `${customerName} estimate is still ready for review.`,
      data: {
        kind: "unsent_estimate",
        jobId
      }
    }
  };
}

async function syncJobReminders({
  jobs = [],
  now = new Date(),
  notificationClient
} = {}) {
  if (!notificationClient || typeof notificationClient !== "object") {
    return {
      scheduled: [],
      canceled: [],
      skipped: "missing_notification_client"
    };
  }

  if (typeof notificationClient.requestPermissionsAsync === "function") {
    try {
      const permission = await notificationClient.requestPermissionsAsync();
      const granted = permission?.granted === true
        || permission?.status === "granted"
        || permission?.ios?.status === 1;
      // Fail closed: an ambiguous or missing permission result (not an
      // explicit `granted: false`) previously fell through this check and
      // was treated as implicitly granted.
      if (!granted) {
        return {
          scheduled: [],
          canceled: [],
          skipped: "permission_denied"
        };
      }
    } catch {
      return {
        scheduled: [],
        canceled: [],
        skipped: "permission_error"
      };
    }
  }

  const desired = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const upcoming = buildUpcomingJobReminder({ job, now });
    if (upcoming) {
      desired.push(upcoming);
    }

    const unsent = buildUnsentEstimateReminder({ job, now });
    if (unsent) {
      desired.push(unsent);
    }
  }

  const existing = typeof notificationClient.getAllScheduledNotificationsAsync === "function"
    ? await notificationClient.getAllScheduledNotificationsAsync()
    : [];

  const canceled = [];
  for (const item of Array.isArray(existing) ? existing : []) {
    const identifier = resolveManagedIdentifier(item);
    if (!identifier) {
      continue;
    }

    if (typeof notificationClient.cancelScheduledNotificationAsync === "function") {
      await notificationClient.cancelScheduledNotificationAsync(identifier);
    }
    canceled.push(identifier);
  }

  const scheduled = [];
  for (const reminder of desired) {
    if (typeof notificationClient.scheduleNotificationAsync !== "function") {
      continue;
    }

    await notificationClient.scheduleNotificationAsync({
      identifier: reminder.identifier,
      content: reminder.content,
      trigger: {
        type: "date",
        date: new Date(reminder.triggerAt),
        channelId: ANDROID_REMINDER_CHANNEL_ID
      }
    });
    scheduled.push(reminder.identifier);
  }

  return {
    scheduled,
    canceled,
    skipped: ""
  };
}

const ANDROID_REMINDER_CHANNEL_ID = "tradeflow-job-reminders";

function createExpoNotificationClient(NotificationsModule) {
  const Notifications = NotificationsModule || null;
  if (!Notifications) {
    return null;
  }

  // Android 8+ silently drops notifications with no channel. Creating this
  // (Android-only; resolves to null elsewhere) once per client is
  // idempotent - the OS updates the existing channel by id if it exists.
  if (typeof Notifications.setNotificationChannelAsync === "function") {
    Notifications.setNotificationChannelAsync(ANDROID_REMINDER_CHANNEL_ID, {
      name: "Job reminders",
      importance: Notifications.AndroidImportance?.DEFAULT ?? 3
    }).catch(() => {});
  }

  return {
    async requestPermissionsAsync() {
      if (typeof Notifications.requestPermissionsAsync !== "function") {
        return { granted: true, status: "granted" };
      }
      return Notifications.requestPermissionsAsync();
    },
    async getAllScheduledNotificationsAsync() {
      if (typeof Notifications.getAllScheduledNotificationsAsync !== "function") {
        return [];
      }
      return Notifications.getAllScheduledNotificationsAsync();
    },
    async cancelScheduledNotificationAsync(identifier) {
      if (typeof Notifications.cancelScheduledNotificationAsync !== "function") {
        return;
      }
      return Notifications.cancelScheduledNotificationAsync(identifier);
    },
    async scheduleNotificationAsync(request) {
      if (typeof Notifications.scheduleNotificationAsync !== "function") {
        return "";
      }
      return Notifications.scheduleNotificationAsync(request);
    }
  };
}

function resolveManagedIdentifier(item) {
  const identifier = sanitizeText(item?.identifier || item?.id);
  if (isManagedReminderIdentifier(identifier)) {
    return identifier;
  }

  const dataKind = sanitizeText(item?.content?.data?.kind);
  const jobId = sanitizeId(item?.content?.data?.jobId);
  if (dataKind === "upcoming_job" && jobId) {
    return `${UPCOMING_REMINDER_PREFIX}${jobId}`;
  }
  if (dataKind === "unsent_estimate" && jobId) {
    return `${UNSENT_REMINDER_PREFIX}${jobId}`;
  }

  return "";
}

function isManagedReminderIdentifier(identifier) {
  return typeof identifier === "string"
    && (identifier.startsWith(UPCOMING_REMINDER_PREFIX) || identifier.startsWith(UNSENT_REMINDER_PREFIX));
}

function resolveReadyTimestampMs(job) {
  const candidates = [job.readyForReviewAt, job.updatedAt, job.createdAt];
  for (const value of candidates) {
    const parsed = Date.parse(String(value || ""));
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return Number.NaN;
}

function normalizeScheduleDate(value) {
  const text = sanitizeText(value);
  if (!text) {
    return "";
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    return "";
  }

  return formatLocalDateKey(new Date(parsed));
}

function scheduleDateAtHour(dateKey, hour) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const trigger = new Date(year, month - 1, day, hour, 0, 0, 0);
  if (!Number.isFinite(trigger.getTime())) {
    return null;
  }

  return trigger;
}

function formatLocalDateKey(date) {
  const source = toDate(date);
  if (!Number.isFinite(source.getTime())) {
    return "";
  }

  const year = source.getFullYear();
  const month = String(source.getMonth() + 1).padStart(2, "0");
  const day = String(source.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function toDate(value) {
  if (value instanceof Date) {
    return value;
  }
  return new Date(value);
}

function sanitizeId(value) {
  if (typeof value === "string") {
    return value.trim().slice(0, 128);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value).slice(0, 128);
  }
  return "";
}

function sanitizeText(value) {
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}
