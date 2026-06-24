import assert from "node:assert/strict";
import test from "node:test";

import { buildCustomerHistoryEntries } from "../apps/mobile/src/jobs/customer-history.js";
import { makeMobileJob } from "./helpers/job-fixtures.js";

test("buildCustomerHistoryEntries matches repeat jobs by phone and sorts newest first", () => {
  const currentJob = makeMobileJob("current", {
    customer: {
      name: "Alex Customer",
      phone: "+1 (555) 222-9999",
      email: "alex@example.com",
      address: "42 Service Lane"
    },
    createdAt: "2026-05-20T12:00:00.000Z"
  });

  const olderMatch = makeMobileJob("older-match", {
    customer: {
      name: "Alex Customer",
      phone: "555-222-9999",
      email: "alex@example.com",
      address: "42 Service Lane"
    },
    createdAt: "2026-05-14T12:00:00.000Z",
    summary: "Older job"
  });

  const newerMatch = makeMobileJob("newer-match", {
    customer: {
      name: "Alex Customer",
      phone: "(555) 222-9999",
      email: "alex@example.com",
      address: "42 Service Lane"
    },
    createdAt: "2026-05-22T12:00:00.000Z",
    summary: "Newer job"
  });

  const unrelatedJob = makeMobileJob("unrelated", {
    customer: {
      name: "Different Customer",
      phone: "555-0100",
      email: "other@example.com",
      address: "100 Other Street"
    },
    createdAt: "2026-05-23T12:00:00.000Z"
  });

  const entries = buildCustomerHistoryEntries(
    [olderMatch, unrelatedJob, newerMatch, currentJob],
    currentJob
  );

  assert.equal(entries.length, 2);
  assert.equal(entries[0].job.id, "newer-match");
  assert.equal(entries[0].matchLabel, "Matched by phone");
  assert.equal(entries[1].job.id, "older-match");
});

test("buildCustomerHistoryEntries ignores placeholder-only names without contact details", () => {
  const currentJob = makeMobileJob("current", {
    customer: {
      name: "New Customer",
      phone: "",
      email: "",
      address: ""
    }
  });

  const matchingNameOnly = makeMobileJob("matching-name-only", {
    customer: {
      name: "New Customer",
      phone: "",
      email: "",
      address: ""
    }
  });

  const entries = buildCustomerHistoryEntries([matchingNameOnly], currentJob);

  assert.equal(entries.length, 0);
});

test("buildCustomerHistoryEntries supports normalized email and address matching with limits", () => {
  const currentJob = makeMobileJob("current", {
    customer: {
      name: "Jordan Lee",
      phone: "",
      email: "Jordan@example.com",
      address: " 118   Oak Street "
    }
  });

  const emailMatch = makeMobileJob("email-match", {
    customer: {
      name: "Jordan Lee",
      phone: "",
      email: " jordan@example.com ",
      address: "No Match"
    },
    createdAt: "2026-05-18T12:00:00.000Z"
  });

  const addressMatch = makeMobileJob("address-match", {
    customer: {
      name: "Jordan Lee",
      phone: "",
      email: "other@example.com",
      address: "118 Oak Street"
    },
    createdAt: "2026-05-19T12:00:00.000Z"
  });

  const entries = buildCustomerHistoryEntries([emailMatch, addressMatch], currentJob, 1);

  assert.equal(entries.length, 1);
  assert.equal(entries[0].job.id, "email-match");
  assert.equal(entries[0].matchLabel, "Matched by email");
});
