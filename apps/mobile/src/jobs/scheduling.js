import { sanitizeString } from "../utils/sanitize.js";

export {
  buildDispatchOverview,
  buildDispatchSections,
  describeJobSchedule,
  formatScheduleDateDisplay,
  formatScheduleDateKey,
  normalizeScheduleDateValue
};

function buildDispatchOverview(jobs, now = new Date()) {
  const items = Array.isArray(jobs) ? jobs : [];
  const todayKey = formatScheduleDateKey(now);
  let scheduledTodayCount = 0;
  let upcomingCount = 0;
  let needsAssignmentCount = 0;

  for (const job of items) {
    const schedule = describeJobSchedule(job, now);
    if (!schedule.assignedTo) {
      needsAssignmentCount += 1;
    }

    if (!schedule.scheduledFor) {
      continue;
    }

    if (schedule.scheduledFor === todayKey) {
      scheduledTodayCount += 1;
      continue;
    }

    if (schedule.scheduledFor > todayKey) {
      upcomingCount += 1;
    }
  }

  return {
    scheduledTodayCount,
    upcomingCount,
    needsAssignmentCount
  };
}

function buildDispatchSections(jobs, now = new Date()) {
  const items = Array.isArray(jobs) ? jobs : [];
  const unscheduledJobs = [];
  const jobsByDate = new Map();

  for (const job of items) {
    const scheduleKey = normalizeScheduleDateValue(job?.scheduledFor);
    if (!scheduleKey) {
      unscheduledJobs.push(job);
      continue;
    }

    if (!jobsByDate.has(scheduleKey)) {
      jobsByDate.set(scheduleKey, []);
    }

    jobsByDate.get(scheduleKey).push(job);
  }

  const sections = [];
  if (unscheduledJobs.length > 0) {
    sections.push(createDispatchSection("unscheduled", "Needs scheduling", unscheduledJobs));
  }

  for (const dateKey of [...jobsByDate.keys()].sort()) {
    const jobsForDate = jobsByDate.get(dateKey) || [];
    sections.push(createDispatchSection(dateKey, formatScheduleDateDisplay(dateKey, now), jobsForDate));
  }

  return sections;
}

function describeJobSchedule(job, now = new Date()) {
  const scheduledFor = normalizeScheduleDateValue(job?.scheduledFor);
  const assignedTo = sanitizeString(job?.assignedTo, "");
  const scheduleLabel = formatScheduleDateDisplay(scheduledFor, now);

  if (!scheduledFor && !assignedTo) {
    return {
      scheduledFor: "",
      assignedTo: "",
      label: "Not yet scheduled"
    };
  }

  if (scheduledFor && assignedTo) {
    return {
      scheduledFor,
      assignedTo,
      label: `Scheduled ${scheduleLabel} - Assigned to ${assignedTo}`
    };
  }

  if (scheduledFor) {
    return {
      scheduledFor,
      assignedTo: "",
      label: `Scheduled ${scheduleLabel} - Needs assignment`
    };
  }

  return {
    scheduledFor: "",
    assignedTo,
    label: `Assigned to ${assignedTo} - No date set`
  };
}

function formatScheduleDateDisplay(value, now = new Date()) {
  const normalized = normalizeScheduleDateValue(value);
  if (!normalized) {
    return "";
  }

  const todayKey = formatScheduleDateKey(now);
  if (normalized === todayKey) {
    return "Today";
  }

  if (normalized === formatScheduleDateKey(addDays(now, 1))) {
    return "Tomorrow";
  }

  const parsed = parseScheduleDateKey(normalized);
  if (!parsed) {
    return normalized;
  }

  return new Intl.DateTimeFormat([], {
    weekday: "short",
    month: "short",
    day: "numeric"
  }).format(parsed);
}

function formatScheduleDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeScheduleDateValue(value) {
  const text = sanitizeString(value, "").trim();
  if (!text) {
    return "";
  }

  const lower = text.toLowerCase();
  if (lower === "today") {
    return formatScheduleDateKey(new Date());
  }

  if (lower === "tomorrow") {
    return formatScheduleDateKey(addDays(new Date(), 1));
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    return "";
  }

  return formatScheduleDateKey(new Date(parsed));
}

function addDays(date, days) {
  const base = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(base.getTime())) {
    return new Date();
  }

  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

function parseScheduleDateKey(value) {
  const match = sanitizeString(value, "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);
  if (!Number.isFinite(parsed.getTime())) {
    return null;
  }

  return parsed;
}

function createDispatchSection(key, title, data) {
  return {
    key,
    title,
    count: Array.isArray(data) ? data.length : 0,
    data: Array.isArray(data) ? data : []
  };
}
