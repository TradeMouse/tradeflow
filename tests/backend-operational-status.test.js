import test from "node:test";
import assert from "node:assert/strict";
import { authHeaders, startBackend } from "./helpers/backend-test-harness.js";
import { makeBackendJob as makeJob } from "./helpers/job-fixtures.js";

async function putJob(baseUrl, job) {
  const response = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(job.id)}`, {
    method: "PUT",
    headers: authHeaders(),
    body: JSON.stringify(job)
  });
  const body = await response.json();
  return { response, body };
}

async function getJob(baseUrl, jobId) {
  const response = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "GET",
    headers: authHeaders()
  });
  const body = await response.json();
  return { response, body };
}

test("operational statuses allow approved → scheduled → in_progress → completed", async () => {
  const job = makeJob("job-ops-happy-path", { status: "approved" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const scheduledPut = await putJob(backend.baseUrl, { ...job, status: "scheduled" });
    assert.equal(scheduledPut.response.status, 200);
    assert.equal(scheduledPut.body.job?.status, "scheduled");

    const inProgressPut = await putJob(backend.baseUrl, {
      ...scheduledPut.body.job,
      status: "in_progress"
    });
    assert.equal(inProgressPut.response.status, 200);
    assert.equal(inProgressPut.body.job?.status, "in_progress");

    const completedPut = await putJob(backend.baseUrl, {
      ...inProgressPut.body.job,
      status: "completed"
    });
    assert.equal(completedPut.response.status, 200);
    assert.equal(completedPut.body.job?.status, "completed");

    const loaded = await getJob(backend.baseUrl, job.id);
    assert.equal(loaded.response.status, 200);
    assert.equal(loaded.body.job?.status, "completed");
  } finally {
    await backend.stop();
  }
});

test("operational statuses reject illegal draft → completed transition", async () => {
  const job = makeJob("job-ops-illegal-draft", { status: "draft" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const { response, body } = await putJob(backend.baseUrl, { ...job, status: "completed" });
    assert.equal(response.status, 409);
    assert.match(String(body.error || ""), /Invalid status transition: draft -> completed/);

    const loaded = await getJob(backend.baseUrl, job.id);
    assert.equal(loaded.response.status, 200);
    assert.equal(loaded.body.job?.status, "draft");
  } finally {
    await backend.stop();
  }
});

test("ready_for_review and customer_signed_off can enter operational statuses", async () => {
  const readyJob = makeJob("job-ops-ready-entry", { status: "ready_for_review" });
  const signedOffJob = makeJob("job-ops-signed-entry", { status: "customer_signed_off" });
  const backend = await startBackend({ seedJobs: [readyJob, signedOffJob] });

  try {
    const readyScheduled = await putJob(backend.baseUrl, {
      ...readyJob,
      status: "scheduled"
    });
    assert.equal(readyScheduled.response.status, 200);
    assert.equal(readyScheduled.body.job?.status, "scheduled");

    const signedNeedsFollowUp = await putJob(backend.baseUrl, {
      ...signedOffJob,
      status: "needs_follow_up"
    });
    assert.equal(signedNeedsFollowUp.response.status, 200);
    assert.equal(signedNeedsFollowUp.body.job?.status, "needs_follow_up");

    const followUpToInProgress = await putJob(backend.baseUrl, {
      ...signedNeedsFollowUp.body.job,
      status: "in_progress"
    });
    assert.equal(followUpToInProgress.response.status, 200);
    assert.equal(followUpToInProgress.body.job?.status, "in_progress");
  } finally {
    await backend.stop();
  }
});

test("completed cannot transition to scheduled", async () => {
  const job = makeJob("job-ops-completed-guard", { status: "approved" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const completedPut = await putJob(backend.baseUrl, { ...job, status: "completed" });
    assert.equal(completedPut.response.status, 200);
    assert.equal(completedPut.body.job?.status, "completed");

    const illegal = await putJob(backend.baseUrl, {
      ...completedPut.body.job,
      status: "scheduled"
    });
    assert.equal(illegal.response.status, 409);
    assert.match(
      String(illegal.body.error || ""),
      /Invalid status transition: completed -> scheduled/
    );

    const reopen = await putJob(backend.baseUrl, {
      ...completedPut.body.job,
      status: "needs_follow_up"
    });
    assert.equal(reopen.response.status, 200);
    assert.equal(reopen.body.job?.status, "needs_follow_up");
  } finally {
    await backend.stop();
  }
});

test("normalizeJob persists needs_follow_up via GET after PUT", async () => {
  const job = makeJob("job-ops-persist-follow-up", { status: "approved" });
  const backend = await startBackend({ seedJobs: [job] });

  try {
    const put = await putJob(backend.baseUrl, {
      ...job,
      status: "needs_follow_up"
    });
    assert.equal(put.response.status, 200);
    assert.equal(put.body.job?.status, "needs_follow_up");

    const loaded = await getJob(backend.baseUrl, job.id);
    assert.equal(loaded.response.status, 200);
    assert.equal(loaded.body.job?.status, "needs_follow_up");
  } finally {
    await backend.stop();
  }
});
