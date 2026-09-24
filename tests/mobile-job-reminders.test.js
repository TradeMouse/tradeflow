import assert from "node:assert/strict";
import test from "node:test";

import {
  buildUpcomingJobReminder,
  buildUnsentEstimateReminder,
  createExpoNotificationClient,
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

test("buildUpcomingJobReminder covers invalid inputs and ISO schedule dates", () => {
  assert.equal(buildUpcomingJobReminder({ job: null, now: NOW }), null);
  assert.equal(buildUpcomingJobReminder({ job: makeJob({ id: "" }), now: NOW }), null);
  assert.equal(
    buildUpcomingJobReminder({
      job: makeJob({ scheduledFor: "2026-06-20", id: 42, customer: { name: 7 } }),
      now: NOW
    }),
    null
  );

  const iso = buildUpcomingJobReminder({
    job: makeJob({
      id: 99,
      scheduledFor: "2026-06-28T15:30:00.000Z",
      customer: {}
    }),
    now: NOW
  });
  assert.ok(iso);
  assert.equal(iso.identifier, "upcoming:99");
  assert.match(iso.content.body, /Customer is scheduled/);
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

test("buildUnsentEstimateReminder covers timestamp fallbacks and invalid jobs", () => {
  assert.equal(buildUnsentEstimateReminder({ job: null }), null);
  assert.equal(
    buildUnsentEstimateReminder({
      job: makeJob({ status: "ready_for_review", id: null, createdAt: "2026-06-20T00:00:00.000Z" })
    }),
    null
  );
  assert.equal(
    buildUnsentEstimateReminder({
      job: makeJob({
        status: "ready_for_review",
        createdAt: "not-a-date",
        updatedAt: "",
        readyForReviewAt: ""
      }),
      now: new Date("2026-06-24T12:00:00.000Z")
    }),
    null
  );

  const fromReadyAt = buildUnsentEstimateReminder({
    job: makeJob({
      status: "ready_for_review",
      readyForReviewAt: "2026-06-22T12:00:00.000Z",
      createdAt: "not-a-date",
      customer: { name: "" }
    }),
    now: new Date("2026-06-24T12:00:00.000Z")
  });
  assert.ok(fromReadyAt);
  assert.match(fromReadyAt.content.body, /Customer estimate/);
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
        },
        {
          identifier: "",
          content: {
            data: { kind: "upcoming_job", jobId: "job-old-upcoming" }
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
  assert.deepEqual(
    canceled.sort(),
    ["unsent:job-stale", "upcoming:job-old-upcoming", "upcoming:old-job"].sort()
  );
  assert.deepEqual(
    result.canceled.sort(),
    ["unsent:job-stale", "upcoming:job-old-upcoming", "upcoming:old-job"].sort()
  );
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

test("syncJobReminders fails closed on an ambiguous (falsy but not explicitly denied) permission result", async () => {
  // Regression test for a low-severity bug: the guard used to be
  // `if (permission && granted === false)`, so a falsy-but-not-`false`
  // permission response (e.g. `undefined`) short-circuited past the
  // permission check entirely and was treated as implicitly granted.
  const result = await syncJobReminders({
    jobs: [makeJob()],
    now: NOW,
    notificationClient: {
      async requestPermissionsAsync() {
        return undefined;
      },
      async getAllScheduledNotificationsAsync() {
        throw new Error("should not load notifications when permission is ambiguous");
      }
    }
  });

  assert.deepEqual(result.scheduled, []);
  assert.deepEqual(result.canceled, []);
  assert.equal(result.skipped, "permission_denied");
});

test("syncJobReminders handles missing clients, permission errors, and ios grants", async () => {
  assert.deepEqual(await syncJobReminders({ jobs: [makeJob()], now: NOW }), {
    scheduled: [],
    canceled: [],
    skipped: "missing_notification_client"
  });

  const permissionError = await syncJobReminders({
    jobs: [makeJob()],
    now: NOW,
    notificationClient: {
      async requestPermissionsAsync() {
        throw new Error("permission boom");
      }
    }
  });
  assert.equal(permissionError.skipped, "permission_error");

  const iosGranted = await syncJobReminders({
    jobs: [
      makeJob({
        id: "job-ios",
        scheduledFor: "2026-06-27"
      })
    ],
    now: NOW,
    notificationClient: {
      async requestPermissionsAsync() {
        return { ios: { status: 1 } };
      },
      async getAllScheduledNotificationsAsync() {
        return null;
      },
      async scheduleNotificationAsync(request) {
        return request.identifier;
      }
    }
  });
  assert.deepEqual(iosGranted.scheduled, ["upcoming:job-ios"]);
  assert.equal(iosGranted.skipped, "");

  const noScheduler = await syncJobReminders({
    jobs: [makeJob({ id: "job-nosched", scheduledFor: "2026-06-27" })],
    now: NOW,
    notificationClient: {
      async getAllScheduledNotificationsAsync() {
        return [{ identifier: "upcoming:stale" }];
      }
    }
  });
  assert.deepEqual(noScheduler.scheduled, []);
  assert.deepEqual(noScheduler.canceled, ["upcoming:stale"]);
});

test("createExpoNotificationClient wraps Notifications module safely", async () => {
  assert.equal(createExpoNotificationClient(null), null);

  const passthrough = createExpoNotificationClient({});
  assert.deepEqual(await passthrough.requestPermissionsAsync(), {
    granted: true,
    status: "granted"
  });
  assert.deepEqual(await passthrough.getAllScheduledNotificationsAsync(), []);
  assert.equal(await passthrough.cancelScheduledNotificationAsync("x"), undefined);
  assert.equal(await passthrough.scheduleNotificationAsync({ identifier: "x" }), "");

  const calls = [];
  const wrapped = createExpoNotificationClient({
    async requestPermissionsAsync() {
      calls.push("perm");
      return { granted: false, status: "denied" };
    },
    async getAllScheduledNotificationsAsync() {
      calls.push("list");
      return [{ identifier: "upcoming:a" }];
    },
    async cancelScheduledNotificationAsync(identifier) {
      calls.push(`cancel:${identifier}`);
    },
    async scheduleNotificationAsync(request) {
      calls.push(`schedule:${request.identifier}`);
      return request.identifier;
    }
  });

  assert.deepEqual(await wrapped.requestPermissionsAsync(), {
    granted: false,
    status: "denied"
  });
  assert.deepEqual(await wrapped.getAllScheduledNotificationsAsync(), [
    { identifier: "upcoming:a" }
  ]);
  await wrapped.cancelScheduledNotificationAsync("upcoming:a");
  assert.equal(
    await wrapped.scheduleNotificationAsync({ identifier: "upcoming:b" }),
    "upcoming:b"
  );
  assert.deepEqual(calls, ["perm", "list", "cancel:upcoming:a", "schedule:upcoming:b"]);
});

test("createExpoNotificationClient creates an Android notification channel so reminders are not silently dropped", async () => {
  const channelCalls = [];
  createExpoNotificationClient({
    async setNotificationChannelAsync(channelId, config) {
      channelCalls.push({ channelId, config });
      return { id: channelId, ...config };
    }
  });

  // setNotificationChannelAsync is fired without being awaited by the
  // caller; give the microtask queue a turn to flush it.
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(channelCalls.length, 1);
  assert.equal(typeof channelCalls[0].channelId, "string");
  assert.ok(channelCalls[0].channelId.length > 0);
  assert.equal(channelCalls[0].config.name, "Job reminders");
});

test("syncJobReminders schedules notifications against the app's notification channel", async () => {
  const scheduleRequests = [];
  const result = await syncJobReminders({
    jobs: [makeJob({ id: "job-channel", scheduledFor: "2026-06-27" })],
    now: NOW,
    notificationClient: {
      async getAllScheduledNotificationsAsync() {
        return [];
      },
      async scheduleNotificationAsync(request) {
        scheduleRequests.push(request);
        return request.identifier;
      }
    }
  });

  assert.equal(result.scheduled.length, 1);
  assert.equal(scheduleRequests.length, 1);
  assert.equal(typeof scheduleRequests[0].trigger.channelId, "string");
  assert.ok(scheduleRequests[0].trigger.channelId.length > 0);
});
