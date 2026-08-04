import assert from "node:assert/strict";
import test from "node:test";

import {
  buildUpcomingJobReminder,
  buildUnsentEstimateReminder,
  syncJobReminders
} from "../apps/mobile/src/jobs/job-reminders.js";

const NOW = new Date(2026, 5, 24, 12, 0, 0);

function makeJob(overrides = {}) {
  return {
    id: "job-reminder-1",
    status: "approved",
    customer: { name: "Alex Rivera" },
    scheduledFor: "2026-06-26",
    createdAt: "2026-06-20T12:00:00.000Z",
    ...overrides
  };
}

test("buildUpcomingJobReminder schedules morning reminder for YYYY-MM-DD jobs", () => {
  const reminder = buildUpcomingJobReminder({
    job: makeJob({ scheduledFor: "2026-06-26" }),
    now: NOW
  });

  assert.ok(reminder);
  assert.equal(reminder.identifier, "upcoming:job-reminder-1");
  assert.equal(reminder.kind, "upcoming_job");
  assert.equal(reminder.scheduledFor, "2026-06-26");
  assert.equal(reminder.triggerAt, new Date(2026, 5, 26, 8, 0, 0).toISOString());
  assert.match(reminder.content.body, /Alex Rivera/);
});

test("buildUpcomingJobReminder skips completed jobs", () => {
  const reminder = buildUpcomingJobReminder({
    job: makeJob({ status: "completed", scheduledFor: "2026-06-26" }),
    now: NOW
  });

  assert.equal(reminder, null);
});

test("buildUpcomingJobReminder skips jobs without a schedule date", () => {
  assert.equal(
    buildUpcomingJobReminder({
      job: makeJob({ scheduledFor: "" }),
      now: NOW
    }),
    null
  );
});

test("buildUnsentEstimateReminder requires ready_for_review older than 24h", () => {
  const aged = buildUnsentEstimateReminder({
    job: makeJob({
      status: "ready_for_review",
      createdAt: "2026-06-22T11:00:00.000Z"
    }),
    now: new Date("2026-06-24T12:00:00.000Z")
  });

  assert.ok(aged);
  assert.equal(aged.identifier, "unsent:job-reminder-1");
  assert.equal(aged.kind, "unsent_estimate");

  const fresh = buildUnsentEstimateReminder({
    job: makeJob({
      status: "ready_for_review",
      createdAt: "2026-06-24T00:00:00.000Z"
    }),
    now: new Date("2026-06-24T12:00:00.000Z")
  });

  assert.equal(fresh, null);

  const wrongStatus = buildUnsentEstimateReminder({
    job: makeJob({
      status: "approved",
      createdAt: "2026-06-20T00:00:00.000Z"
    }),
    now: new Date("2026-06-24T12:00:00.000Z")
  });

  assert.equal(wrongStatus, null);
});

test("syncJobReminders cancels managed reminders and schedules desired ones", async () => {
  const canceled = [];
  const scheduled = [];
  const permissionCalls = [];

  const notificationClient = {
    async requestPermissionsAsync() {
      permissionCalls.push(true);
      return { granted: true, status: "granted" };
    },
    async getAllScheduledNotificationsAsync() {
      return [
        { identifier: "upcoming:old-job" },
        { identifier: "unrelated-system" },
        {
          identifier: "",
          content: {
            data: { kind: "unsent_estimate", jobId: "job-stale" }
          }
        }
      ];
    },
    async cancelScheduledNotificationAsync(identifier) {
      canceled.push(identifier);
    },
    async scheduleNotificationAsync(request) {
      scheduled.push(request.identifier);
      return request.identifier;
    }
  };

  const result = await syncJobReminders({
    jobs: [
      makeJob({
        id: "job-upcoming",
        status: "approved",
        scheduledFor: "2026-06-27",
        customer: { name: "Dana" }
      }),
      makeJob({
        id: "job-unsent",
        status: "ready_for_review",
        scheduledFor: "",
        createdAt: "2026-06-20T12:00:00.000Z",
        customer: { name: "Morgan" }
      }),
      makeJob({
        id: "job-done",
        status: "completed",
        scheduledFor: "2026-06-28"
      })
    ],
    now: NOW,
    notificationClient
  });

  assert.equal(permissionCalls.length, 1);
  assert.deepEqual(canceled.sort(), ["unsent:job-stale", "upcoming:old-job"].sort());
  assert.deepEqual(result.canceled.sort(), ["unsent:job-stale", "upcoming:old-job"].sort());
  assert.deepEqual(scheduled.sort(), ["unsent:job-unsent", "upcoming:job-upcoming"].sort());
  assert.deepEqual(result.scheduled.sort(), ["unsent:job-unsent", "upcoming:job-upcoming"].sort());
  assert.equal(result.skipped, "");
});

test("syncJobReminders skips gracefully when permission is denied", async () => {
  const result = await syncJobReminders({
    jobs: [makeJob()],
    now: NOW,
    notificationClient: {
      async requestPermissionsAsync() {
        return { granted: false, status: "denied" };
      },
      async getAllScheduledNotificationsAsync() {
        throw new Error("should not load notifications");
      }
    }
  });

  assert.deepEqual(result.scheduled, []);
  assert.deepEqual(result.canceled, []);
  assert.equal(result.skipped, "permission_denied");
});
