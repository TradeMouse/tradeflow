import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDispatchOverview,
  buildDispatchSections,
  describeJobSchedule,
  formatScheduleDateDisplay,
  formatScheduleDateKey,
  normalizeScheduleDateValue
} from "../apps/mobile/src/jobs/scheduling.js";
import {
  applyVoiceEditInstructions,
  buildEditableJobUpdate,
  createEditableJobForm,
  summarizeVoiceEditChanges
} from "../apps/mobile/src/jobs/job-editing.js";

const BASE_JOB = Object.freeze({
  id: "job-schedule-1",
  customer: {
    name: "New Customer",
    phone: "",
    address: "",
    email: ""
  },
  tradeType: "general",
  laborRate: 95,
  status: "draft",
  scheduledFor: "",
  assignedTo: "",
  summary: "Urgency: Normal",
  lineItems: [],
  recommendedFollowUp: "",
  customerMessage: "",
  rawTranscript: "",
  customerSignOff: null,
  delivery: null,
  createdAt: "2026-05-14T00:00:00.000Z"
});

test("createEditableJobForm and buildEditableJobUpdate preserve schedule fields", () => {
  const form = createEditableJobForm({
    ...BASE_JOB,
    scheduledFor: "2026-06-24",
    assignedTo: "Dana"
  });

  assert.equal(form.scheduledFor, "2026-06-24");
  assert.equal(form.assignedTo, "Dana");

  const updated = buildEditableJobUpdate(BASE_JOB, {
    ...form,
    scheduledFor: "2026-06-25",
    assignedTo: "Morgan"
  });

  assert.equal(updated.scheduledFor, "2026-06-25");
  assert.equal(updated.assignedTo, "Morgan");
});

test("createEditableJobForm and buildEditableJobUpdate preserve operational status", () => {
  const form = createEditableJobForm({
    ...BASE_JOB,
    status: "scheduled"
  });

  assert.equal(form.status, "scheduled");

  const updated = buildEditableJobUpdate(
    { ...BASE_JOB, status: "scheduled" },
    {
      ...form,
      status: "in_progress"
    }
  );

  assert.equal(updated.status, "in_progress");
});

test("applyVoiceEditInstructions supports schedule and dispatch commands", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Schedule for 2026-06-30. Assign to Mike."
  );

  assert.equal(updated.scheduledFor, "2026-06-30");
  assert.equal(updated.assignedTo, "Mike");
});

test("summarizeVoiceEditChanges includes schedule and assignment fields", () => {
  const updated = applyVoiceEditInstructions(
    BASE_JOB,
    "Schedule for 2026-06-30. Assign to Mike."
  );

  const summary = summarizeVoiceEditChanges(BASE_JOB, updated);
  assert.deepEqual(
    summary.map((item) => item.label),
    [
      "Scheduled date",
      "Assigned to"
    ]
  );
});

test("buildDispatchOverview tracks scheduled and unassigned work", () => {
  const now = new Date(2026, 5, 24, 12, 0, 0);
  const overview = buildDispatchOverview([
    {
      id: "job-today",
      scheduledFor: "2026-06-24",
      assignedTo: "Dana"
    },
    {
      id: "job-future",
      scheduledFor: "2026-06-25",
      assignedTo: "Morgan"
    },
    {
      id: "job-unassigned",
      scheduledFor: "",
      assignedTo: ""
    }
  ], now);

  assert.deepEqual(overview, {
    scheduledTodayCount: 1,
    upcomingCount: 1,
    needsAssignmentCount: 1
  });
});

test("buildDispatchSections groups jobs into calendar-style buckets", () => {
  const now = new Date(2026, 5, 24, 12, 0, 0);
  const sections = buildDispatchSections([
    {
      id: "job-unscheduled",
      scheduledFor: "",
      assignedTo: ""
    },
    {
      id: "job-today",
      scheduledFor: "2026-06-24",
      assignedTo: "Dana"
    },
    {
      id: "job-tomorrow",
      scheduledFor: "2026-06-25",
      assignedTo: "Morgan"
    },
    {
      id: "job-later",
      scheduledFor: "2026-06-27",
      assignedTo: "Leah"
    }
  ], now);

  assert.deepEqual(
    sections.map((section) => section.key),
    [
      "unscheduled",
      "2026-06-24",
      "2026-06-25",
      "2026-06-27"
    ]
  );
  assert.deepEqual(sections[0].data.map((item) => item.id), ["job-unscheduled"]);
  assert.equal(sections[1].count, 1);
  assert.equal(sections[2].count, 1);
  assert.equal(sections[3].count, 1);
});

test("schedule helpers normalize natural language dates and assigned-only jobs", () => {
  const now = new Date(2026, 5, 24, 12, 0, 0);
  const actualToday = new Date();
  const actualTomorrow = new Date(actualToday.getFullYear(), actualToday.getMonth(), actualToday.getDate() + 1);

  assert.equal(formatScheduleDateKey(now), "2026-06-24");
  assert.equal(formatScheduleDateKey("invalid"), "");
  assert.equal(normalizeScheduleDateValue(" today "), formatScheduleDateKey(actualToday));
  assert.equal(normalizeScheduleDateValue("tomorrow"), formatScheduleDateKey(actualTomorrow));
  assert.equal(normalizeScheduleDateValue("2026-06-26T08:30:00-07:00"), "2026-06-26");
  assert.equal(normalizeScheduleDateValue("not-a-date"), "");
  assert.equal(formatScheduleDateDisplay("2026-06-24", now), "Today");
  assert.equal(formatScheduleDateDisplay("2026-06-25", now), "Tomorrow");
  assert.notEqual(formatScheduleDateDisplay("2026-06-26", now), "");
  assert.deepEqual(describeJobSchedule({ assignedTo: "Dana" }, now), {
    scheduledFor: "",
    assignedTo: "Dana",
    label: "Assigned to Dana - No date set"
  });
  assert.deepEqual(describeJobSchedule({ scheduledFor: "2026-06-24" }, now), {
    scheduledFor: "2026-06-24",
    assignedTo: "",
    label: "Scheduled Today - Needs assignment"
  });
  assert.deepEqual(
    buildDispatchOverview([
      { id: "job-assigned-only", scheduledFor: "", assignedTo: "" },
      { id: "job-today", scheduledFor: "2026-06-24", assignedTo: "Taylor" },
      { id: "job-tomorrow", scheduledFor: "2026-06-25", assignedTo: "Morgan" }
    ], now),
    {
      scheduledTodayCount: 1,
      upcomingCount: 1,
      needsAssignmentCount: 1
    }
  );
  assert.deepEqual(
    buildDispatchSections([
      { id: "job-unscheduled", scheduledFor: "", assignedTo: "" },
      { id: "job-today", scheduledFor: "2026-06-24", assignedTo: "Taylor" },
      { id: "job-tomorrow", scheduledFor: "2026-06-25", assignedTo: "Morgan" }
    ], now).map((section) => section.key),
    [
      "unscheduled",
      "2026-06-24",
      "2026-06-25"
    ]
  );
});

test("schedule helpers cover empty, today, tomorrow, and future dispatch states", () => {
  const now = new Date(2026, 5, 24, 12, 0, 0);
  const todayKey = formatScheduleDateKey(now);
  const tomorrowKey = formatScheduleDateKey(new Date(2026, 5, 25, 12, 0, 0));
  const futureKey = "2026-06-29";
  const actualTodayKey = formatScheduleDateKey(new Date());
  const actualTomorrowKey = formatScheduleDateKey(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1));

  assert.equal(formatScheduleDateDisplay("", now), "");
  assert.equal(normalizeScheduleDateValue(null), "");
  assert.equal(normalizeScheduleDateValue("today"), actualTodayKey);
  assert.equal(normalizeScheduleDateValue("tomorrow"), actualTomorrowKey);
  assert.equal(normalizeScheduleDateValue("2026-06-26T08:30:00-07:00"), "2026-06-26");
  assert.equal(normalizeScheduleDateValue("not-a-date"), "");
  assert.equal(formatScheduleDateDisplay(todayKey, now), "Today");
  assert.equal(formatScheduleDateDisplay(tomorrowKey, now), "Tomorrow");
  assert.notEqual(formatScheduleDateDisplay(futureKey, now), "");

  assert.deepEqual(describeJobSchedule({}, now), {
    scheduledFor: "",
    assignedTo: "",
    label: "Not yet scheduled"
  });
  assert.deepEqual(describeJobSchedule({ assignedTo: "Dana" }, now), {
    scheduledFor: "",
    assignedTo: "Dana",
    label: "Assigned to Dana - No date set"
  });
  assert.deepEqual(describeJobSchedule({ scheduledFor: todayKey }, now), {
    scheduledFor: todayKey,
    assignedTo: "",
    label: "Scheduled Today - Needs assignment"
  });
  assert.deepEqual(describeJobSchedule({ scheduledFor: futureKey, assignedTo: "Morgan" }, now), {
    scheduledFor: futureKey,
    assignedTo: "Morgan",
    label: `Scheduled ${formatScheduleDateDisplay(futureKey, now)} - Assigned to Morgan`
  });

  assert.deepEqual(
    buildDispatchOverview([
      { id: "unscheduled", assignedTo: "", scheduledFor: "" },
      { id: "today-assigned", assignedTo: "Dana", scheduledFor: todayKey },
      { id: "tomorrow-unassigned", assignedTo: "", scheduledFor: tomorrowKey },
      { id: "future-assigned", assignedTo: "Morgan", scheduledFor: futureKey }
    ], now),
    {
      scheduledTodayCount: 1,
      upcomingCount: 2,
      needsAssignmentCount: 2
    }
  );

  assert.deepEqual(
    buildDispatchSections([
      { id: "unscheduled", assignedTo: "", scheduledFor: "" },
      { id: "today-assigned", assignedTo: "Dana", scheduledFor: todayKey },
      { id: "tomorrow-unassigned", assignedTo: "", scheduledFor: tomorrowKey },
      { id: "future-assigned", assignedTo: "Morgan", scheduledFor: futureKey }
    ], now).map((section) => section.key),
    [
      "unscheduled",
      todayKey,
      tomorrowKey,
      futureKey
    ]
  );
});
