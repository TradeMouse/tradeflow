import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import TestRenderer from "react-test-renderer";
import {
  installMobileSourceTranspiler,
  installModuleLoadStubs,
  mobileRequire
} from "./helpers/mobile-source-loader.js";

const { act } = TestRenderer;

globalThis.__DEV__ = false;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createStubComponent(name) {
  function StubComponent(props) {
    return React.createElement(name, props);
  }

  StubComponent.displayName = name;
  return StubComponent;
}

const reactNativeStub = Object.freeze({
  ActivityIndicator: createStubComponent("ActivityIndicator"),
  Animated: {
    View: createStubComponent("Animated.View"),
    Value: class AnimatedValue {
      constructor(value) {
        this._value = value;
      }

      setValue(value) {
        this._value = value;
      }
    },
    timing() {
      return {
        start(callback) {
          if (typeof callback === "function") {
            callback({ finished: true });
          }
        },
        stop() {}
      };
    },
    sequence(animations) {
      return {
        start(callback) {
          for (const animation of animations || []) {
            animation?.start?.();
          }
          if (typeof callback === "function") {
            callback({ finished: true });
          }
        },
        stop() {
          for (const animation of animations || []) {
            animation?.stop?.();
          }
        }
      };
    },
    loop(animation) {
      return {
        start(callback) {
          animation?.start?.(callback);
        },
        stop() {
          animation?.stop?.();
        }
      };
    }
  },
  Pressable: createStubComponent("Pressable"),
  StyleSheet: {
    create(value) {
      return value;
    },
    hairlineWidth: 1
  },
  Text: createStubComponent("Text"),
  View: createStubComponent("View"),
  Image: createStubComponent("Image"),
  RefreshControl: createStubComponent("RefreshControl"),
  SectionList: createStubComponent("SectionList"),
  Alert: {
    alert() {}
  }
});

const restoreModuleLoadStubs = installModuleLoadStubs({
  react: React,
  "react-native": reactNativeStub
});
const restoreMobileSourceTranspiler = installMobileSourceTranspiler();

const { Banner } = mobileRequire("./src/ui/banner.js");
const { EmptyState } = mobileRequire("./src/ui/empty-state.js");
const { LoadingState } = mobileRequire("./src/ui/loading-state.js");
const { RecordPulse } = mobileRequire("./src/ui/record-pulse.js");
const { MOTION, COLORS } = mobileRequire("./src/ui/theme.js");
const {
  JobListHero,
  EmptyJobsState,
  ErrorBanner,
  JobCard
} = mobileRequire("./src/screens/job-list-components.js");
const {
  JobDetailCaptureSection,
  JobDetailHeroPanel
} = mobileRequire("./src/screens/job-detail-components.js");

restoreMobileSourceTranspiler();
restoreModuleLoadStubs();

function getTextContent(node) {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }

  if (!node || typeof node !== "object") {
    return "";
  }

  const children = node.props?.children;
  if (Array.isArray(children)) {
    return children.map(getTextContent).join("");
  }

  return getTextContent(children);
}

function findText(root, value) {
  const node = root.findAll(
    (candidate) => candidate.type === "Text" && getTextContent(candidate) === value
  )[0];
  assert.ok(node, `Expected text "${value}"`);
  return node;
}

function assertNoText(root, value) {
  const matches = root.findAll(
    (candidate) => candidate.type === "Text" && getTextContent(candidate) === value
  );
  assert.equal(matches.length, 0, `Did not expect text "${value}"`);
}

test("theme motion trio exposes record pulse and stepper durations", () => {
  assert.equal(MOTION.recordPulse.durationMs, 900);
  assert.equal(MOTION.stepper.durationMs, 220);
  assert.equal(MOTION.approveSuccess.durationMs, 420);
  assert.equal(COLORS.accent, "#1F5C8B");
});

test("Banner renders tone title and optional recovery action", async () => {
  let pressed = 0;
  let renderer;

  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(Banner, {
        tone: "warning",
        title: "Sync issue",
        actionLabel: "Retry",
        onAction: () => {
          pressed += 1;
        }
      }, "Pending updates need attention.")
    );
  });

  findText(renderer.root, "Sync issue");
  findText(renderer.root, "Pending updates need attention.");
  const action = renderer.root.find(
    (node) => node.type === "Pressable" && node.props.accessibilityLabel === "Retry"
  );
  await act(async () => {
    action.props.onPress();
  });
  assert.equal(pressed, 1);
  renderer.unmount();
});

test("EmptyState and LoadingState share recovery-friendly copy patterns", async () => {
  let created = 0;
  let emptyRenderer;
  let loadingRenderer;

  await act(async () => {
    emptyRenderer = TestRenderer.create(
      React.createElement(EmptyState, {
        title: "No jobs yet",
        body: "Create a job to begin.",
        actionLabel: "Create Job",
        onAction: () => {
          created += 1;
        }
      })
    );
    loadingRenderer = TestRenderer.create(
      React.createElement(LoadingState, {
        title: "Loading jobs",
        body: "Pulling the latest queue.",
        compact: false
      })
    );
  });

  findText(emptyRenderer.root, "No jobs yet");
  findText(loadingRenderer.root, "Loading jobs");
  const createButton = emptyRenderer.root.find(
    (node) => node.type === "Pressable" && node.props.accessibilityLabel === "Create Job"
  );
  await act(async () => {
    createButton.props.onPress();
  });
  assert.equal(created, 1);
  emptyRenderer.unmount();
  loadingRenderer.unmount();
});

test("RecordPulse wraps children and accepts active recording state", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(
        RecordPulse,
        { active: true },
        React.createElement("Text", null, "Start Voice Recording")
      )
    );
  });
  findText(renderer.root, "Start Voice Recording");
  await act(async () => {
    renderer.update(
      React.createElement(
        RecordPulse,
        { active: false },
        React.createElement("Text", null, "Start Voice Recording")
      )
    );
  });
  findText(renderer.root, "Start Voice Recording");
  renderer.unmount();
});

test("JobListHero is brand + Create Job first — no metric dashboard collage", async () => {
  let createPressed = 0;
  let renderer;

  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(JobListHero, {
        dispatchOverview: {
          scheduledTodayCount: 2,
          upcomingCount: 1,
          needsAssignmentCount: 0
        },
        loading: false,
        creatingJob: false,
        onCreateJob: () => {
          createPressed += 1;
        },
        onOpenConfig: () => {}
      })
    );
  });

  findText(renderer.root, "tradeflow");
  findText(renderer.root, "Create Job");
  findText(renderer.root, "Today 2 · Upcoming 1 · Unassigned 0");
  assertNoText(renderer.root, "jobs today");
  assertNoText(renderer.root, "ready to send");
  assertNoText(renderer.root, "Daily Queue");
  assertNoText(renderer.root, "Current Jobs");

  const createButton = renderer.root.find(
    (node) => node.type === "Pressable" && node.props.accessibilityLabel === "Create job"
  );
  await act(async () => {
    createButton.props.onPress();
  });
  assert.equal(createPressed, 1);
  renderer.unmount();
});

test("EmptyJobsState exposes Create Job recovery action", async () => {
  let created = 0;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(EmptyJobsState, {
        creatingJob: false,
        loading: false,
        onCreateJob: () => {
          created += 1;
        }
      })
    );
  });
  findText(renderer.root, "No jobs yet");
  const action = renderer.root.find(
    (node) => node.type === "Pressable" && node.props.accessibilityLabel === "Create Job"
  );
  assert.equal(action.props.disabled, false);
  await act(async () => {
    action.props.onPress();
  });
  assert.equal(created, 1);
  renderer.unmount();
});

test("EmptyJobsState disables Create Job while jobs are loading", async () => {
  let created = 0;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(EmptyJobsState, {
        creatingJob: false,
        loading: true,
        onCreateJob: () => {
          created += 1;
        }
      })
    );
  });

  const action = renderer.root.find(
    (node) => node.type === "Pressable" && node.props.accessibilityLabel === "Create Job"
  );
  assert.equal(action.props.disabled, true);
  assert.equal(created, 0);
  renderer.unmount();
});

test("ErrorBanner title stays generic for shared jobsError slot", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ErrorBanner, { errorText: "Network unavailable" }),
        React.createElement(ErrorBanner, { errorText: "Could not create job right now." }),
        React.createElement(JobCard, {
          job: {
            id: "job-1",
            status: "ready_for_review",
            tradeType: "Plumbing",
            customer: { name: "Ada Lovelace" },
            scheduledFor: "2026-10-06"
          },
          conflictDetail: null,
          onPress: () => {}
        })
      )
    );
  });

  const genericTitles = renderer.root.findAll(
    (node) => node.type === "Text" && getTextContent(node) === "Something went wrong"
  );
  assert.equal(genericTitles.length, 2);
  assertNoText(renderer.root, "Could not refresh jobs");
  findText(renderer.root, "Network unavailable");
  findText(renderer.root, "Could not create job right now.");
  findText(renderer.root, "Ada Lovelace");
  findText(renderer.root, "Ready to Send");
  renderer.unmount();
});

test("JobCard conflict banner keeps recovery hint when lastError is present", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(JobCard, {
        job: {
          id: "job-conflict-1",
          status: "draft",
          tradeType: "Electrical",
          customer: { name: "Grace Hopper" },
          scheduledFor: "2026-10-07"
        },
        conflictDetail: {
          conflictCount: 2,
          lastError: "etag mismatch"
        },
        onPress: () => {}
      })
    );
  });

  findText(renderer.root, "Sync conflict (2)");
  findText(
    renderer.root,
    "Last error: etag mismatch\nOpen this job, refresh, then tap Retry Queue."
  );
  renderer.unmount();
});

test("Capture section is record-first with pulse wrapper and Record title", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(JobDetailCaptureSection, {
        captureDisabled: false,
        isRecording: true,
        recordingBusy: false,
        captureBusy: false,
        processingCapture: false,
        savingJob: false,
        approving: false,
        onToggleRecording: () => {},
        onCapturePhoto: () => {},
        onPickPhoto: () => {},
        photoSource: null,
        latestPhotoName: "Latest photo"
      })
    );
  });

  findText(renderer.root, "Record");
  findText(renderer.root, "Stop Recording & Process");
  findText(renderer.root, "Recording — tap to stop");
  findText(renderer.root, "Photos");
  assertNoText(renderer.root, "Voice & Photo Capture");
  renderer.unmount();
});

test("Job detail hero drops Work Order eyebrow clutter", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(JobDetailHeroPanel, {
        customerTitle: "Ada Lovelace",
        tradeTypeLabel: "Plumbing",
        scheduleLabel: "Today",
        statusLabel: "Draft",
        laborRateLabel: "$95/hr",
        onBack: () => {},
        onRefresh: () => {},
        onOpenConfig: () => {}
      })
    );
  });

  findText(renderer.root, "Ada Lovelace");
  findText(renderer.root, "Plumbing · Today");
  assertNoText(renderer.root, "Work Order");
  renderer.unmount();
});
