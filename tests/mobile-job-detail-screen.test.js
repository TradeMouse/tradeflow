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

const scrollToCalls = [];

const ScrollViewStub = React.forwardRef(function ScrollViewStub(props, ref) {
  React.useImperativeHandle(ref, () => ({
    scrollTo(options) {
      scrollToCalls.push(options);
    }
  }));
  return React.createElement("ScrollView", props, props.children);
});
ScrollViewStub.displayName = "ScrollView";

const reactNativeStub = Object.freeze({
  Alert: {
    alert() {}
  },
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

      interpolate() {
        return "40%";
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
  Image: createStubComponent("Image"),
  KeyboardAvoidingView: createStubComponent("KeyboardAvoidingView"),
  Linking: {
    async openURL() {}
  },
  Platform: {
    OS: "ios",
    select(options) {
      return options?.ios ?? options?.default;
    }
  },
  Pressable: createStubComponent("Pressable"),
  ScrollView: ScrollViewStub,
  StyleSheet: {
    create(value) {
      return value;
    }
  },
  Text: createStubComponent("Text"),
  TextInput: createStubComponent("TextInput"),
  View: createStubComponent("View"),
  useWindowDimensions() {
    return {
      width: 390,
      height: 844,
      scale: 2,
      fontScale: 1
    };
  }
});

const audioRecorderStub = {
  uri: "",
  async stop() {},
  async prepareToRecordAsync() {},
  record() {}
};

const audioModuleStub = {
  async requestRecordingPermissionsAsync() {
    return { granted: true };
  }
};

const imagePickerStub = {
  cameraPermissionGranted: true,
  libraryPermissionGranted: true,
  nextCameraResult: {
    canceled: true,
    assets: []
  },
  nextLibraryResult: {
    canceled: true,
    assets: []
  },
  async launchCameraAsync() {
    return imagePickerStub.nextCameraResult;
  },
  async launchImageLibraryAsync() {
    return imagePickerStub.nextLibraryResult;
  },
  async requestCameraPermissionsAsync() {
    return { granted: imagePickerStub.cameraPermissionGranted };
  },
  async requestMediaLibraryPermissionsAsync() {
    return { granted: imagePickerStub.libraryPermissionGranted };
  }
};

const restoreModuleLoadStubs = installModuleLoadStubs({
  react: React,
  "react-native": reactNativeStub,
  "expo-audio": {
    AudioModule: audioModuleStub,
    RecordingPresets: {
      HIGH_QUALITY: {}
    },
    async setAudioModeAsync() {},
    useAudioRecorder() {
      return audioRecorderStub;
    }
  },
  "expo-image-picker": imagePickerStub
});
const restoreMobileSourceTranspiler = installMobileSourceTranspiler();
const jobDetailScreenModule = mobileRequire("./src/screens/job-detail-screen.js");
const { JobDetailScreen } = jobDetailScreenModule;
const {
  addDays,
  canJumpToJobDetailStep,
  canShowOperationalStatusControls,
  formatHistoryDate,
  getJobDetailStepProgress,
  isJobDetailStepChangeBlocked,
  isSafePhotoPreviewUrl,
  isTrustedMediaUrl,
  JOB_DETAIL_STEPS,
  normalizeJobDetailStepIndex,
  toReadableChannel,
  toReadableDeliveryStatus,
  toReadableStatus
} = jobDetailScreenModule;
restoreMobileSourceTranspiler();
restoreModuleLoadStubs();

const {
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View
} = reactNativeStub;
const {
  JobDetailActionPanel,
  JobDetailCaptureSection,
  JobDetailConsentSection,
  JobDetailDeliverySection,
  JobDetailHeroPanel,
  JobDetailStatusStack
} = mobileRequire("./src/screens/job-detail-components.js");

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

function findTextNode(root, label) {
  const matches = root.findAll(
    (node) => node.type === Text && getTextContent(node) === label
  );
  assert.ok(matches.length > 0, `Expected to find text node "${label}"`);
  return matches[0];
}

function findPressableForText(root, label) {
  let node = findTextNode(root, label);

  while (node && node.type !== Pressable) {
    node = node.parent;
  }

  assert.ok(node, `Expected to find pressable ancestor for "${label}"`);
  return node;
}

function findPressablesForText(root, label) {
  return root.findAll(
    (node) => node.type === Pressable && getTextContent(node) === label
  );
}

function findPressableByAccessibilityLabel(root, label) {
  const matches = root.findAll(
    (node) => node.type === Pressable && node.props?.accessibilityLabel === label
  );
  assert.ok(matches.length > 0, `Expected to find pressable with accessibility label "${label}"`);
  return matches[0];
}

function findTextInputByPlaceholder(root, placeholder) {
  const matches = root.findAll(
    (node) => node.type === TextInput && node.props?.placeholder === placeholder
  );
  assert.ok(matches.length > 0, `Expected to find text input with placeholder "${placeholder}"`);
  return matches[0];
}

function findScrollViewByProp(root, propName) {
  const matches = root.findAll(
    (node) => node.type === ScrollView && node.props?.[propName]
  );
  assert.ok(matches.length > 0, `Expected to find scroll view with prop "${propName}"`);
  return matches[0];
}

function findViewByOnLayout(root) {
  const matches = root.findAll(
    (node) => node.type === View && typeof node.props?.onLayout === "function"
  );
  assert.ok(matches.length > 0, "Expected to find a view with an onLayout handler");
  return matches[0];
}

async function pressNextStep(root, times = 1) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      findPressableForText(root, "Next").props.onPress();
    });
  }
}

async function goToJobDetailStep(root, stepKey, fromStepKey = "capture") {
  const fromIndex = JOB_DETAIL_STEPS.findIndex((step) => step.key === fromStepKey);
  const targetIndex = JOB_DETAIL_STEPS.findIndex((step) => step.key === stepKey);
  assert.ok(fromIndex >= 0, `Unknown job detail step "${fromStepKey}"`);
  assert.ok(targetIndex >= 0, `Unknown job detail step "${stepKey}"`);
  assert.ok(targetIndex >= fromIndex, `Cannot advance from "${fromStepKey}" to earlier step "${stepKey}"`);
  await pressNextStep(root, targetIndex - fromIndex);
}

function exercisePressableStyles(root) {
  for (const node of root.findAll(
    (candidate) => candidate.type === Pressable && typeof candidate.props?.style === "function"
  )) {
    node.props.style({ pressed: false });
    node.props.style({ pressed: true });
  }
}

const BASE_JOB = Object.freeze({
  id: "job-detail-1",
  customer: {
    name: "New Customer",
    phone: "",
    email: "",
    address: ""
  },
  tradeType: "general",
  laborRate: 95,
  status: "draft",
  scheduledFor: "",
  assignedTo: "",
  summary: "Urgency: Normal",
  recommendedFollowUp: "Confirm estimate details.",
  customerMessage: "",
  lineItems: [
    {
      description: "Initial site assessment",
      quantity: 1,
      unitPrice: 95,
      total: 95
    }
  ],
  photos: [],
  createdAt: "2026-05-20T23:20:00.000Z"
});

function createProps(job) {
  return {
    jobs: [BASE_JOB],
    job,
    approving: false,
    captureResultText: "",
    captureReviewState: null,
    captureStatusText: "",
    errorText: "",
    queueStatus: null,
    retryingOfflineQueue: false,
    mediaBaseUrl: "",
    mediaHeaders: null,
    onBack: () => {},
    onRefresh: async () => {},
    onApprove: async () => {},
    onClearJobConflicts: async () => 0,
    onRetryOfflineQueue: async () => {},
    onSaveJob: async () => {},
    onOpenConfig: () => {},
    onProcessVoiceCapture: async () => {},
    onAddPhoto: async () => {},
    processingCapture: false,
    captureStatusText: "",
    captureResultText: "",
    savingJob: false,
    workflowState: null,
    onClearCaptureReview: () => {}
  };
}

test("job detail screen renders safely when the selected job is missing", async () => {
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(null))
      );
    });

    findTextNode(renderer.root, "Job workflow");
    findTextNode(renderer.root, "Capture · 1 of 5");
    findTextNode(renderer.root, "Record");
    findTextNode(renderer.root, "Next");

    await goToJobDetailStep(renderer.root, "details");
    findTextNode(renderer.root, "Customer");

    await goToJobDetailStep(renderer.root, "review", "details");
    findTextNode(renderer.root, "No delivery record yet");
    findTextNode(renderer.root, "No consent record yet");
    findTextNode(renderer.root, "Review and send below");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail screen keeps unsaved edits when a background job update lands mid-edit, but resyncs once switching jobs", async () => {
  const dirtyEditJob = {
    ...BASE_JOB,
    customer: { ...BASE_JOB.customer, name: "Original Customer" }
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(dirtyEditJob))
      );
    });

    await goToJobDetailStep(renderer.root, "details");

    assert.equal(findTextInputByPlaceholder(renderer.root, "Customer name").props.value, "Original Customer");

    await act(async () => {
      findTextInputByPlaceholder(renderer.root, "Customer name").props.onChangeText("Taylor In Progress");
    });
    assert.equal(findTextInputByPlaceholder(renderer.root, "Customer name").props.value, "Taylor In Progress");

    // Simulate a background event (e.g. a queue flush completing, or a photo
    // attach) handing back a *new* object for the same job while the user is
    // still mid-edit. Previously this silently reset the whole form.
    const backgroundRefreshedJob = {
      ...dirtyEditJob,
      customer: { ...dirtyEditJob.customer }
    };
    await act(async () => {
      renderer.update(
        React.createElement(JobDetailScreen, createProps(backgroundRefreshedJob))
      );
    });

    assert.equal(findTextInputByPlaceholder(renderer.root, "Customer name").props.value, "Taylor In Progress");

    // Switching to a genuinely different job must still discard the old,
    // unsaved edits and load the new job's data.
    const otherJob = {
      ...dirtyEditJob,
      id: "job-detail-2",
      customer: { ...dirtyEditJob.customer, name: "Other Job Customer" }
    };
    await act(async () => {
      renderer.update(
        React.createElement(JobDetailScreen, createProps(otherJob))
      );
    });

    await goToJobDetailStep(renderer.root, "details");
    assert.equal(findTextInputByPlaceholder(renderer.root, "Customer name").props.value, "Other Job Customer");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail screen resyncs the edit form after a save succeeds", async () => {
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, {
          ...createProps(BASE_JOB),
          onSaveJob: async () => true
        })
      );
    });

    await goToJobDetailStep(renderer.root, "details");

    await act(async () => {
      findTextInputByPlaceholder(renderer.root, "Customer name").props.onChangeText("Saved Customer");
    });

    await goToJobDetailStep(renderer.root, "review", "details");

    await act(async () => {
      await findPressableForText(renderer.root, "Save Changes").props.onPress();
    });

    // After a successful save, a subsequent job update (e.g. the server's
    // saved copy coming back through the normal refresh path) should be
    // trusted again. Same job id keeps the guided step position.
    const savedJob = {
      ...BASE_JOB,
      customer: { ...BASE_JOB.customer, name: "Saved Customer" }
    };
    await act(async () => {
      renderer.update(
        React.createElement(JobDetailScreen, {
          ...createProps(savedJob),
          onSaveJob: async () => true
        })
      );
    });

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "2. Customer. Confirm customer and job details."
      ).props.onPress();
    });
    assert.equal(findTextInputByPlaceholder(renderer.root, "Customer name").props.value, "Saved Customer");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail screen helper utilities cover status, date, and media guards", () => {
  assert.equal(formatHistoryDate("invalid"), "Date unavailable");
  assert.match(formatHistoryDate("2026-01-05T00:00:00.000Z"), /2026/);

  assert.equal(toReadableStatus("draft"), "Draft");
  assert.equal(toReadableStatus("recording_added"), "Voice Added");
  assert.equal(toReadableStatus("transcribing"), "Transcribing");
  assert.equal(toReadableStatus("extracting"), "Building Draft");
  assert.equal(toReadableStatus("ready_for_review"), "Ready to Send");
  assert.equal(
    toReadableStatus("approved", { status: "pending_consent" }, null),
    "Consent Requested"
  );
  assert.equal(
    toReadableStatus("approved", { status: "sent" }, { status: "approved" }),
    "Sent"
  );
  assert.equal(
    toReadableStatus("approved", { status: "failed" }, { status: "approved" }),
    "Send Pending"
  );
  assert.equal(toReadableStatus("customer_signed_off"), "Customer Signed Off");
  assert.equal(toReadableStatus("scheduled"), "Scheduled");
  assert.equal(toReadableStatus("in_progress"), "In Progress");
  assert.equal(toReadableStatus("completed"), "Completed");
  assert.equal(toReadableStatus("needs_follow_up"), "Needs Follow Up");
  assert.equal(toReadableStatus("unknown"), "In Progress");

  assert.equal(canShowOperationalStatusControls("ready_for_review"), true);
  assert.equal(canShowOperationalStatusControls("approved"), true);
  assert.equal(canShowOperationalStatusControls("customer_signed_off"), true);
  assert.equal(canShowOperationalStatusControls("scheduled"), true);
  assert.equal(canShowOperationalStatusControls("in_progress"), true);
  assert.equal(canShowOperationalStatusControls("completed"), true);
  assert.equal(canShowOperationalStatusControls("needs_follow_up"), true);
  assert.equal(canShowOperationalStatusControls("draft"), false);
  assert.equal(canShowOperationalStatusControls("transcribing"), false);

  assert.equal(toReadableDeliveryStatus("sent"), "Sent");
  assert.equal(toReadableDeliveryStatus("failed"), "Not Sent");
  assert.equal(toReadableDeliveryStatus("partial"), "Partially Sent");
  assert.equal(toReadableDeliveryStatus("pending"), "In Progress");

  assert.equal(toReadableChannel("sms"), "Text Message");
  assert.equal(toReadableChannel("email"), "Email");
  assert.equal(toReadableChannel("multi"), "Multi-channel");
  assert.equal(toReadableChannel("direct"), "Direct Message");

  const baseDate = new Date(2026, 0, 5);
  const shiftedDate = addDays(baseDate, 2);
  assert.equal(shiftedDate.getFullYear(), 2026);
  assert.equal(shiftedDate.getMonth(), 0);
  assert.equal(shiftedDate.getDate(), 7);
  assert.equal(addDays("invalid", 3) instanceof Date, true);

  assert.equal(
    isTrustedMediaUrl(
      "https://media.tradeflow.example/api/media/photo-1.jpg",
      "https://media.tradeflow.example"
    ),
    true
  );
  assert.equal(
    isTrustedMediaUrl(
      "https://media.tradeflow.example/api/uploads/photo-1.jpg",
      "https://media.tradeflow.example"
    ),
    false
  );
  assert.equal(isTrustedMediaUrl("not-a-url", "https://media.tradeflow.example"), false);
  assert.equal(isSafePhotoPreviewUrl("file:///tmp/photo.jpg", ""), true);
  assert.equal(
    isSafePhotoPreviewUrl(
      "https://media.tradeflow.example/api/media/photo-1.jpg",
      "https://media.tradeflow.example"
    ),
    true
  );
  assert.equal(
    isSafePhotoPreviewUrl("https://example.invalid/photo.jpg", "https://media.tradeflow.example"),
    false
  );
});

test("job detail screen prompts to send a consent link for an unconsented phone number", async () => {
  const jobNeedingConsent = {
    ...BASE_JOB,
    id: "job-needs-consent",
    status: "ready_for_review",
    customer: {
      name: "Consent Customer",
      phone: "555-0123",
      email: "consent@example.com",
      address: "1 Consent Way"
    }
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(jobNeedingConsent))
      );
    });

    // Regression check for the needsSmsConsent bug: it used to read
    // editableJob.customerPhone (a path that never exists — buildEditableJobUpdate
    // always nests phone under customer.phone), so this hint never rendered for
    // any job regardless of whether the customer had a phone number on file.
    await goToJobDetailStep(renderer.root, "review");
    findTextNode(renderer.root, "Send Consent Link");
    findTextNode(renderer.root, "Consent required");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail screen does not prompt for consent when the customer has no phone number", async () => {
  const jobWithoutPhone = {
    ...BASE_JOB,
    id: "job-without-phone",
    status: "ready_for_review"
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(jobWithoutPhone))
      );
    });

    await goToJobDetailStep(renderer.root, "review");
    findTextNode(renderer.root, "Send Estimate");
    const consentLinkMatches = renderer.root.findAll(
      (node) => node.type === Text && getTextContent(node) === "Send Consent Link"
    );
    assert.equal(consentLinkMatches.length, 0);
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail dispatch chips update operational status through save path", async () => {
  const savedJobs = [];
  const readyJob = {
    ...BASE_JOB,
    id: "job-ops-status-controls",
    status: "ready_for_review",
    customer: {
      name: "Ops Customer",
      phone: "555-0199",
      email: "ops@example.com",
      address: "12 Dispatch Way"
    }
  };

  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, {
          ...createProps(readyJob),
          onSaveJob: async (jobToSave) => {
            savedJobs.push(jobToSave);
          }
        })
      );
    });

    await goToJobDetailStep(renderer.root, "schedule");

    findPressableByAccessibilityLabel(renderer.root, "Set job status to Scheduled");
    findPressableByAccessibilityLabel(renderer.root, "Set job status to In Progress");
    findPressableByAccessibilityLabel(renderer.root, "Set job status to Completed");
    findPressableByAccessibilityLabel(renderer.root, "Set job status to Needs Follow Up");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "Set job status to In Progress"
      ).props.onPress();
    });

    findTextNode(renderer.root, "In Progress");

    await goToJobDetailStep(renderer.root, "review", "schedule");

    await act(async () => {
      await findPressableForText(renderer.root, "Save Changes").props.onPress();
    });

    assert.equal(savedJobs.length, 1);
    assert.equal(savedJobs[0].status, "in_progress");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail hides operational status chips for draft jobs", async () => {
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps({
          ...BASE_JOB,
          status: "draft"
        }))
      );
    });

    await goToJobDetailStep(renderer.root, "schedule");

    const matches = renderer.root.findAll(
      (node) => node.type === Pressable
        && typeof node.props?.accessibilityLabel === "string"
        && node.props.accessibilityLabel.startsWith("Set job status to ")
    );
    assert.equal(matches.length, 0);
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail guided step helpers gate progress and jump targets", () => {
  assert.equal(JOB_DETAIL_STEPS.length, 5);
  assert.deepEqual(
    JOB_DETAIL_STEPS.map((step) => step.key),
    ["capture", "details", "schedule", "estimate", "review"]
  );
  assert.equal(normalizeJobDetailStepIndex(-2), 0);
  assert.equal(normalizeJobDetailStepIndex(99), 4);
  assert.equal(normalizeJobDetailStepIndex("nope"), 0);
  assert.equal(canJumpToJobDetailStep(0, 0), true);
  assert.equal(canJumpToJobDetailStep(1, 0), false);
  assert.equal(canJumpToJobDetailStep(2, 2), true);
  assert.equal(canJumpToJobDetailStep(3, 2), false);
  assert.equal(getJobDetailStepProgress(0), 0.2);
  assert.equal(getJobDetailStepProgress(4), 1);
  assert.equal(
    isJobDetailStepChangeBlocked({
      activeStepKey: "capture",
      targetIndex: 1,
      activeIndex: 0,
      isRecording: true,
      recordingBusy: false
    }),
    true
  );
  assert.equal(
    isJobDetailStepChangeBlocked({
      activeStepKey: "capture",
      targetIndex: 1,
      activeIndex: 0,
      isRecording: false,
      recordingBusy: true
    }),
    true
  );
  assert.equal(
    isJobDetailStepChangeBlocked({
      activeStepKey: "capture",
      targetIndex: 0,
      activeIndex: 0,
      isRecording: true,
      recordingBusy: false
    }),
    false
  );
  assert.equal(
    isJobDetailStepChangeBlocked({
      activeStepKey: "details",
      targetIndex: 2,
      activeIndex: 1,
      isRecording: false,
      recordingBusy: false
    }),
    false
  );
});

test("job detail guided flow advances with Next and blocks skipping ahead", async () => {
  scrollToCalls.length = 0;
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(BASE_JOB))
      );
    });

    findTextNode(renderer.root, "Capture · 1 of 5");
    const lockedEstimate = findPressableByAccessibilityLabel(
      renderer.root,
      "4. Estimate. Review line items and the customer message."
    );
    assert.equal(lockedEstimate.props.disabled, true);

    await pressNextStep(renderer.root, 1);
    findTextNode(renderer.root, "Customer · 2 of 5");
    findTextNode(renderer.root, "Customer");
    assert.ok(
      scrollToCalls.some((call) => call?.y === 0),
      "Expected step change to scroll the screen back to the top"
    );

    await pressNextStep(renderer.root, 1);
    findTextNode(renderer.root, "Schedule · 3 of 5");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "1. Capture. Record the job and attach photos."
      ).props.onPress();
    });
    findTextNode(renderer.root, "Capture · 1 of 5");
    findTextNode(renderer.root, "Record");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "3. Schedule. Pick the service day and assignee."
      ).props.onPress();
    });
    findTextNode(renderer.root, "Schedule · 3 of 5");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "5. Review. Consent, delivery, and send."
      ).props.onPress();
    });
    findTextNode(renderer.root, "Schedule · 3 of 5");

    await pressNextStep(renderer.root, 2);
    findTextNode(renderer.root, "Review · 5 of 5");
    findTextNode(renderer.root, "Review and send below");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail guided flow keeps Capture open while recording is active", async () => {
  scrollToCalls.length = 0;
  let renderer;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, createProps(BASE_JOB))
      );
    });

    await act(async () => {
      await findPressableForText(renderer.root, "Start Voice Recording").props.onPress();
    });

    findTextNode(renderer.root, "Stop Recording & Process");
    findTextNode(renderer.root, "Stop recording before leaving Capture.");

    const nextWhileRecording = findPressableForText(renderer.root, "Next");
    assert.equal(nextWhileRecording.props.disabled, true);

    await act(async () => {
      nextWhileRecording.props.onPress();
    });
    findTextNode(renderer.root, "Capture · 1 of 5");
    findTextNode(renderer.root, "Stop Recording & Process");

    // Reach a later step first, return to Capture, then start recording so rail
    // jumps would otherwise be unlocked.
    await act(async () => {
      await findPressableForText(renderer.root, "Stop Recording & Process").props.onPress();
    });

    await pressNextStep(renderer.root, 2);
    findTextNode(renderer.root, "Schedule · 3 of 5");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "1. Capture. Record the job and attach photos."
      ).props.onPress();
    });

    await act(async () => {
      await findPressableForText(renderer.root, "Start Voice Recording").props.onPress();
    });

    findTextNode(renderer.root, "Stop Recording & Process");
    const lockedSchedule = findPressableByAccessibilityLabel(
      renderer.root,
      "3. Schedule. Pick the service day and assignee."
    );
    assert.equal(lockedSchedule.props.disabled, true);

    await act(async () => {
      lockedSchedule.props.onPress();
    });
    findTextNode(renderer.root, "Capture · 1 of 5");
    findTextNode(renderer.root, "Stop Recording & Process");
  } finally {
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});

test("job detail subcomponents render the major delivery, consent, and action states", async () => {
  let heroRenderer;
  let workflowRenderer;
  let progressRenderer;
  let deliveryRenderer;
  let consentRenderer;
  let captureRenderer;
  let actionRenderer;

  await act(async () => {
    heroRenderer = TestRenderer.create(
      React.createElement(JobDetailHeroPanel, {
        customerTitle: "Jordan Lee",
        tradeTypeLabel: "plumbing",
        scheduleLabel: "Scheduled Today - Assigned to Taylor",
        statusLabel: "Consent Requested",
        laborRateLabel: "Labor rate $145.00/hr",
        onBack: () => {},
        onRefresh: () => {},
        onOpenConfig: () => {}
      })
    );
  });

  await act(async () => {
    workflowRenderer = TestRenderer.create(
      React.createElement(JobDetailStatusStack, {
        activeWorkflowState: {
          title: "Applying your recorded changes",
          body: "Tradeflow is turning the voice note into editable job updates.",
          steps: ["Transcribing the recording", "Updating the job fields"]
        },
        errorText: "Sync failed",
        captureErrorText: "Capture failed",
        captureStatusText: "Processing voice note",
        captureResultText: "Voice note queued.",
        captureReviewState: {
          title: "Review needed",
          body: "Low confidence update",
          changes: [
            { key: "summary", label: "Scope summary" },
            { key: "customerMessage", label: "Customer message" }
          ]
        },
        onClearCaptureReview: () => {},
        hasQueuedOperations: true,
        pendingQueueCount: 3,
        conflictQueueCount: 1,
        conflictErrorText: "Queue conflict",
        queueRetryHint: "Retry after refresh",
        retryingOfflineQueue: false,
        clearingJobConflicts: false,
        onClearConflicts: () => {},
        onRetryOfflineQueue: () => {},
        jobId: "job-detail-1"
      })
    );
  });

  await act(async () => {
    progressRenderer = TestRenderer.create(
      React.createElement(JobDetailStatusStack, {
        activeWorkflowState: null,
        errorText: "",
        captureErrorText: "",
        captureStatusText: "Processing voice note",
        captureResultText: "Voice note queued.",
        captureReviewState: null,
        onClearCaptureReview: null,
        hasQueuedOperations: false,
        pendingQueueCount: 0,
        conflictQueueCount: 0,
        conflictErrorText: "",
        queueRetryHint: "",
        retryingOfflineQueue: false,
        clearingJobConflicts: false,
        onClearConflicts: () => {},
        onRetryOfflineQueue: () => {},
        jobId: "job-detail-1"
      })
    );
  });

  await act(async () => {
    deliveryRenderer = TestRenderer.create(
      React.createElement(React.Fragment, null,
        React.createElement(JobDetailDeliverySection, {
          deliveryMetadata: {
            status: "pending_consent",
            channel: "multi",
            recipient: "+15551112222",
            attemptCount: 2,
            lastAttemptAt: "2026-06-01T12:05:00.000Z",
            targets: [
              {
                channel: "sms",
                recipient: "+15551112222",
                provider: "twilio"
              },
              {
                channel: "email",
                recipient: "jordan@example.com",
                provider: "resend"
              }
            ],
            customerSignOff: {
              statusLabel: "Approved",
              createdAt: "2026-06-01T12:03:00.000Z",
              viewedAt: "2026-06-01T12:04:00.000Z",
              signedOffAt: "2026-06-01T12:06:00.000Z",
              expiresAt: "2026-06-08T12:06:00.000Z",
              updatedAt: "2026-06-01T12:06:30.000Z",
              note: "Looks good"
            }
          },
          hasDeliveryMetadata: true
        }),
        React.createElement(JobDetailDeliverySection, {
          deliveryMetadata: null,
          hasDeliveryMetadata: false
        })
      )
    );
  });

  await act(async () => {
    consentRenderer = TestRenderer.create(
      React.createElement(React.Fragment, null,
        React.createElement(JobDetailConsentSection, {
          deliveryMetadata: {
            smsConsent: {
              status: "requested",
              requestedAt: "2026-06-01T11:59:00.000Z",
              updatedAt: "2026-06-01T12:00:00.000Z",
              requestedPhone: "+15551112222"
            }
          }
        }),
        React.createElement(JobDetailConsentSection, {
          deliveryMetadata: {
            smsConsent: {
              status: "approved",
              requestedAt: "2026-06-01T11:59:00.000Z",
              approvedAt: "2026-06-01T12:00:00.000Z",
              updatedAt: "2026-06-01T12:00:00.000Z",
              requestedPhone: "+15551112222"
            }
          }
        }),
        React.createElement(JobDetailConsentSection, {
          deliveryMetadata: {}
        })
      )
    );
  });

  await act(async () => {
    captureRenderer = TestRenderer.create(
      React.createElement(React.Fragment, null,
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
          photoSource: {
            uri: "https://media.tradeflow.example/api/media/photo-1.jpg"
          },
          latestPhotoName: "Kitchen sink.jpg"
        }),
        React.createElement(JobDetailCaptureSection, {
          captureDisabled: false,
          isRecording: false,
          recordingBusy: true,
          captureBusy: true,
          processingCapture: false,
          savingJob: false,
          approving: false,
          onToggleRecording: () => {},
          onCapturePhoto: () => {},
          onPickPhoto: () => {},
          photoSource: null,
          latestPhotoName: "Latest photo"
        }),
        React.createElement(JobDetailCaptureSection, {
          captureDisabled: false,
          isRecording: false,
          recordingBusy: false,
          captureBusy: false,
          processingCapture: true,
          savingJob: false,
          approving: false,
          onToggleRecording: () => {},
          onCapturePhoto: () => {},
          onPickPhoto: () => {},
          photoSource: null,
          latestPhotoName: "Latest photo"
        })
      )
    );
  });

  await act(async () => {
    actionRenderer = TestRenderer.create(
      React.createElement(React.Fragment, null,
        React.createElement(JobDetailActionPanel, {
          savingJob: false,
          approving: false,
          processingCapture: false,
          canSend: true,
          retryableSend: false,
          hasSuccessfulDelivery: false,
          revisionCandidate: true,
          hasRevisionChanges: true,
          needsSmsConsent: false,
          onSavePress: () => {},
          onApprovePress: () => {}
        }),
        React.createElement(JobDetailActionPanel, {
          savingJob: false,
          approving: false,
          processingCapture: false,
          canSend: true,
          retryableSend: false,
          hasSuccessfulDelivery: false,
          revisionCandidate: false,
          hasRevisionChanges: false,
          needsSmsConsent: true,
          onSavePress: () => {},
          onApprovePress: () => {}
        }),
        React.createElement(JobDetailActionPanel, {
          savingJob: true,
          approving: false,
          processingCapture: false,
          canSend: false,
          retryableSend: true,
          pendingConsentDelivery: false,
          hasSuccessfulDelivery: true,
          revisionCandidate: false,
          hasRevisionChanges: false,
          needsSmsConsent: false,
          onSavePress: () => {},
          onApprovePress: () => {}
        }),
        React.createElement(JobDetailActionPanel, {
          savingJob: false,
          approving: false,
          processingCapture: false,
          canSend: true,
          retryableSend: true,
          pendingConsentDelivery: true,
          hasSuccessfulDelivery: false,
          revisionCandidate: false,
          hasRevisionChanges: false,
          needsSmsConsent: true,
          onSavePress: () => {},
          onApprovePress: () => {}
        }),
        React.createElement(JobDetailActionPanel, {
          savingJob: false,
          approving: false,
          processingCapture: false,
          canSend: true,
          retryableSend: false,
          pendingConsentDelivery: false,
          hasSuccessfulDelivery: false,
          revisionCandidate: false,
          hasRevisionChanges: false,
          needsSmsConsent: false,
          onSavePress: () => {},
          onApprovePress: () => {}
        })
      )
    );
  });

  try {
    exercisePressableStyles(heroRenderer.root);
    exercisePressableStyles(workflowRenderer.root);
    exercisePressableStyles(progressRenderer.root);
    exercisePressableStyles(deliveryRenderer.root);
    exercisePressableStyles(consentRenderer.root);
    exercisePressableStyles(captureRenderer.root);
    exercisePressableStyles(actionRenderer.root);

    findTextNode(heroRenderer.root, "Jordan Lee");
    findTextNode(heroRenderer.root, "plumbing · Scheduled Today - Assigned to Taylor");
    findTextNode(heroRenderer.root, "Consent Requested");
    findTextNode(workflowRenderer.root, "Applying your recorded changes");
    findTextNode(workflowRenderer.root, "Sync failed");
    findTextNode(workflowRenderer.root, "Job sync queue");
    findTextNode(workflowRenderer.root, "Retry Queue");
    // Workflow owns the primary interrupt slot — capture/review banners stay collapsed.
    assert.equal(
      workflowRenderer.root.findAll(
        (node) => node.type === Text && getTextContent(node) === "Review needed"
      ).length,
      0
    );
    assert.equal(
      workflowRenderer.root.findAll(
        (node) => node.type === Text && getTextContent(node) === "Capture failed"
      ).length,
      0
    );
    findTextNode(progressRenderer.root, "Processing voice note");
    assert.equal(
      progressRenderer.root.findAll(
        (node) => node.type === Text && getTextContent(node) === "Voice note queued."
      ).length,
      0
    );
    findTextNode(deliveryRenderer.root, "Status Consent Requested");
    findTextNode(deliveryRenderer.root, "Delivered to all contacts");
    findTextNode(deliveryRenderer.root, "No delivery record yet");
    findTextNode(consentRenderer.root, "Consent needed");
    findTextNode(consentRenderer.root, "Consent approved");
    findTextNode(consentRenderer.root, "No consent record yet");
    findTextNode(captureRenderer.root, "Stop Recording & Process");
    findTextNode(captureRenderer.root, "Working...");
    findTextNode(captureRenderer.root, "Applying changes...");
    findTextNode(captureRenderer.root, "Capture Photo");
    findTextNode(captureRenderer.root, "Pick Photo");
    findTextNode(actionRenderer.root, "Send Consent Link");
    findTextNode(actionRenderer.root, "Send Revised Estimate");
    findTextNode(actionRenderer.root, "Retry Send");
    findTextNode(actionRenderer.root, "Queue Estimate");
    findTextNode(actionRenderer.root, "Save Changes");
    findTextNode(actionRenderer.root, "Save Revised Estimate");
    findTextNode(actionRenderer.root, "Saving...");
    findTextNode(actionRenderer.root, "Send Estimate");
    findTextNode(actionRenderer.root, "Waiting on consent");
    findTextNode(actionRenderer.root, "Consent link sent. After the customer opts in, tap Queue Estimate.");
    findTextNode(actionRenderer.root, "Send did not complete. Fix contact details if needed, then retry.");
  } finally {
    heroRenderer.unmount();
    workflowRenderer.unmount();
    progressRenderer.unmount();
    deliveryRenderer.unmount();
    consentRenderer.unmount();
    captureRenderer.unmount();
    actionRenderer.unmount();
  }
});

test("job detail screen supports editing, dispatch, capture, and send actions", async () => {
  const now = 1717243200000;
  const originalNow = Date.now;
  const openUrlCalls = [];
  const alertCalls = [];
  const savedJobs = [];
  const approveCalls = [];
  const captureCalls = [];
  const photoCalls = [];
  const clearedJobIds = [];
  const retryCalls = [];
  const clearReviewCalls = [];
  const actionCalls = [];

  reactNativeStub.Alert.alert = (...args) => {
    alertCalls.push(args);
  };
  reactNativeStub.Linking.openURL = async (url) => {
    openUrlCalls.push(url);
    if (openUrlCalls.length > 1) {
      throw new Error("blocked");
    }
  };

  imagePickerStub.cameraPermissionGranted = true;
  imagePickerStub.libraryPermissionGranted = true;
  imagePickerStub.nextCameraResult = {
    canceled: false,
    assets: [
      {
        uri: "file:///tmp/capture-photo.jpg",
        width: 1024,
        height: 768
      }
    ]
  };
  imagePickerStub.nextLibraryResult = {
    canceled: false,
    assets: [
      {
        uri: "file:///tmp/library-photo.jpg",
        width: 800,
        height: 600
      }
    ]
  };

  const currentJob = {
    id: "job-active-1",
    customer: {
      name: "Jordan Lee",
      phone: "5551112222",
      email: "jordan@example.com",
      address: "100 Main St"
    },
    tradeType: "plumbing",
    laborRate: 145,
    status: "customer_signed_off",
    scheduledFor: "",
    assignedTo: "",
    summary: "Replace leaking shutoff valve",
    recommendedFollowUp: "Schedule pressure test tomorrow.",
    customerMessage: "",
    lineItems: [],
    photos: [
      {
        url: "https://media.tradeflow.example/api/media/photo-1.jpg",
        name: "Kitchen sink.jpg"
      }
    ],
    createdAt: "2026-06-01T12:00:00.000Z",
    delivery: {
      status: "sent",
      channel: "multi",
      recipient: "+15551112222",
      attemptCount: 2,
      lastAttemptAt: "2026-06-01T12:05:00.000Z",
      targets: [
        {
          channel: "sms",
          recipient: "+15551112222",
          provider: "twilio",
          attemptedAt: "2026-06-01T12:05:00.000Z"
        },
        {
          channel: "email",
          recipient: "jordan@example.com",
          provider: "resend",
          attemptedAt: "2026-06-01T12:05:01.000Z"
        }
      ],
      customerSignOff: {
        status: "approved",
        statusLabel: "Approved",
        requestedAt: "2026-06-01T12:03:00.000Z",
        viewedAt: "2026-06-01T12:04:00.000Z",
        signedOffAt: "2026-06-01T12:06:00.000Z",
        updatedAt: "2026-06-01T12:06:30.000Z",
        note: "Looks good"
      }
    },
    smsConsent: {
      status: "approved",
      statusLabel: "Approved",
      requestedAt: "2026-06-01T11:59:00.000Z",
      approvedAt: "2026-06-01T12:00:00.000Z",
      updatedAt: "2026-06-01T12:00:00.000Z",
      requestedPhone: "+15551112222",
      note: "Reply YES"
    }
  };

  const jobs = [
    currentJob,
    {
      id: "job-history-phone",
      customer: {
        name: "Other Customer",
        phone: "5551112222",
        email: "other@example.com",
        address: "200 Other St"
      },
      tradeType: "electrical",
      status: "approved",
      summary: "Phone match",
      createdAt: "2026-05-20T00:00:00.000Z"
    },
    {
      id: "job-history-email",
      customer: {
        name: "Other Customer",
        phone: "4440000000",
        email: "jordan@example.com",
        address: "201 Other St"
      },
      tradeType: "carpentry",
      status: "approved",
      summary: "Email match",
      createdAt: "2026-05-21T00:00:00.000Z"
    },
    {
      id: "job-history-address",
      customer: {
        name: "Other Customer",
        phone: "3330000000",
        email: "other@example.com",
        address: "100 Main St"
      },
      tradeType: "hvac",
      status: "approved",
      summary: "Address match",
      createdAt: "bad-date"
    },
    {
      id: "job-history-name",
      customer: {
        name: "Jordan Lee",
        phone: "2220000000",
        email: "other@example.com",
        address: "202 Other St"
      },
      tradeType: "plumbing",
      status: "approved",
      summary: "Name match",
      createdAt: "2026-05-22T00:00:00.000Z"
    }
  ];

  let renderer;
  try {
    Date.now = () => now;

    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(JobDetailScreen, {
          jobs,
          job: currentJob,
          approving: false,
          errorText: "Unable to sync latest changes.",
          queueStatus: {
            pendingCount: 2,
            conflictCount: 1,
            latestConflictError: "Queue conflict",
            retryHint: "Refresh this job, then retry."
          },
          retryingOfflineQueue: false,
          mediaBaseUrl: "https://media.tradeflow.example",
          mediaHeaders: {
            Authorization: "Bearer demo-token"
          },
          onBack: () => actionCalls.push("back"),
          onRefresh: () => actionCalls.push("refresh"),
          onApprove: async (jobToApprove, message) => {
            approveCalls.push({ job: jobToApprove, message });
          },
          onClearJobConflicts: async (jobId) => {
            clearedJobIds.push(jobId);
            return 2;
          },
          onRetryOfflineQueue: async (jobId) => {
            retryCalls.push(jobId);
          },
          onSaveJob: async (jobToSave) => {
            savedJobs.push(jobToSave);
          },
          onOpenConfig: () => actionCalls.push("settings"),
          onProcessVoiceCapture: async (payload) => {
            captureCalls.push(payload);
          },
          onAddPhoto: async (payload) => {
            photoCalls.push(payload);
          },
          processingCapture: false,
          captureStatusText: "Processing voice note",
          captureResultText: "Voice note queued.",
          captureReviewState: {
            title: "Review needed",
            body: "Low confidence update",
            changes: [
              { key: "summary", label: "Scope summary" },
              { key: "customerMessage", label: "Customer message" }
            ]
          },
          savingJob: false,
          workflowState: null,
          onClearCaptureReview: () => clearReviewCalls.push("reviewed")
        })
      );
    });

    exercisePressableStyles(renderer.root);

    findTextNode(renderer.root, "Job workflow");
    findTextNode(renderer.root, "Capture · 1 of 5");
    findTextNode(renderer.root, "Review needed");
    findTextNode(renderer.root, "Clear Conflicts");
    findTextNode(renderer.root, "Retry Queue");
    findTextNode(renderer.root, "Reviewed");
    // Review banner wins over capture status/result when both are present.
    assert.equal(
      renderer.root.findAll(
        (node) => node.type === Text && getTextContent(node) === "Processing voice note"
      ).length,
      0
    );
    assert.equal(
      renderer.root.findAll(
        (node) => node.type === Text && getTextContent(node) === "Voice note queued."
      ).length,
      0
    );

    await act(async () => {
      await findPressableForText(renderer.root, "Back").props.onPress();
      await findPressableForText(renderer.root, "Refresh").props.onPress();
      await findPressableForText(renderer.root, "Settings").props.onPress();
    });

    assert.deepEqual(actionCalls, ["back", "refresh", "settings"]);

    await act(async () => {
      await findPressableForText(renderer.root, "Capture Photo").props.onPress();
      await findPressableForText(renderer.root, "Pick Photo").props.onPress();
    });

    assert.deepEqual(photoCalls, [
      {
        uri: "file:///tmp/capture-photo.jpg",
        width: 1024,
        height: 768
      },
      {
        uri: "file:///tmp/library-photo.jpg",
        width: 800,
        height: 600
      }
    ]);

    await act(async () => {
      await findPressableForText(renderer.root, "Start Voice Recording").props.onPress();
    });

    findTextNode(renderer.root, "Stop Recording & Process");

    audioRecorderStub.uri = "file:///tmp/voice-note.m4a";
    Date.now = () => now + 2000;

    await act(async () => {
      findPressableForText(renderer.root, "Stop Recording & Process").props.onPress();
    });

    assert.equal(captureCalls.length, 1);
    assert.equal(captureCalls[0].mimeType, "audio/mp4");
    assert.equal(captureCalls[0].uri, "file:///tmp/voice-note.m4a");
    assert.ok(captureCalls[0].durationMillis >= 1000);

    Date.now = () => now;

    await act(async () => {
      findPressableForText(renderer.root, "Reviewed").props.onPress();
      await findPressableForText(renderer.root, "Clear Conflicts").props.onPress();
      await findPressableForText(renderer.root, "Retry Queue").props.onPress();
    });

    assert.deepEqual(clearReviewCalls, ["reviewed"]);
    assert.deepEqual(clearedJobIds, ["job-active-1"]);
    assert.deepEqual(retryCalls, ["job-active-1"]);
    assert.equal(alertCalls.length > 0, true);

    await goToJobDetailStep(renderer.root, "schedule");

    findTextNode(renderer.root, "Matched by phone");
    findTextNode(renderer.root, "Matched by email");
    findTextNode(renderer.root, "Matched by address");
    findTextNode(renderer.root, "Matched by name");
    findTextNode(renderer.root, "Date unavailable");
    findTextNode(renderer.root, "Unable to sync latest changes.");

    await act(async () => {
      findTextInputByPlaceholder(renderer.root, "Dispatcher, tech, or crew").props.onChangeText("Taylor");
    });

    await act(async () => {
      findPressableForText(renderer.root, "Today").props.onPress();
    });

    findTextNode(renderer.root, "plumbing · Scheduled Today - Assigned to Taylor");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "4. Estimate. Review line items and the customer message."
      ).props.onPress();
    });

    // Future steps stay locked until Next unlocks them.
    findTextNode(renderer.root, "Schedule · 3 of 5");

    await goToJobDetailStep(renderer.root, "estimate", "schedule");
    findTextNode(renderer.root, "Estimate · 4 of 5");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "2. Customer. Confirm customer and job details."
      ).props.onPress();
    });
    findTextNode(renderer.root, "Customer · 2 of 5");

    await act(async () => {
      findPressableByAccessibilityLabel(
        renderer.root,
        "4. Estimate. Review line items and the customer message."
      ).props.onPress();
    });
    findTextNode(renderer.root, "Estimate · 4 of 5");

    await act(async () => {
      findTextInputByPlaceholder(renderer.root, "Message shown to the customer").props.onChangeText("Send before 5 PM");
    });

    const descriptionInputsBeforeAdd = renderer.root.findAll(
      (node) => node.type === TextInput && node.props?.placeholder === "Description"
    );
    assert.equal(descriptionInputsBeforeAdd.length, 1);

    await act(async () => {
      findPressableForText(renderer.root, "Add Estimate Item").props.onPress();
    });

    const descriptionInputs = renderer.root.findAll(
      (node) => node.type === TextInput && node.props?.placeholder === "Description"
    );
    const quantityInputs = renderer.root.findAll(
      (node) => node.type === TextInput && node.props?.placeholder === "Qty"
    );
    const priceInputs = renderer.root.findAll(
      (node) => node.type === TextInput && node.props?.placeholder === "Price"
    );

    await act(async () => {
      descriptionInputs[0].props.onChangeText("Diagnostic labor");
      quantityInputs[0].props.onChangeText("2");
      priceInputs[0].props.onChangeText("150");
      descriptionInputs[1].props.onChangeText("Replacement parts");
      quantityInputs[1].props.onChangeText("1");
      priceInputs[1].props.onChangeText("35");
    });

    await act(async () => {
      await findPressableForText(renderer.root, "Lookup supplier pricing").props.onPress();
    });

    assert.equal(openUrlCalls.length, 1);
    assert.match(openUrlCalls[0], /supplier%20pricing/i);

    await act(async () => {
      await findPressableForText(renderer.root, "Lookup supplier pricing").props.onPress();
    });

    assert.equal(alertCalls.some(([title]) => title === "Supplier pricing"), true);

    const removeButtons = findPressablesForText(renderer.root, "Remove");
    await act(async () => {
      await removeButtons[removeButtons.length - 1].props.onPress();
    });

    await goToJobDetailStep(renderer.root, "review", "estimate");
    findTextNode(renderer.root, "Review · 5 of 5");
    findTextNode(renderer.root, "Review and send below");

    await act(async () => {
      await findPressableForText(renderer.root, "Save Revised Estimate").props.onPress();
      await findPressableForText(renderer.root, "Send Revised Estimate").props.onPress();
    });

    assert.equal(savedJobs.length, 1);
    assert.equal(savedJobs[0].status, "ready_for_review");
    assert.equal(savedJobs[0].delivery, null);
    assert.equal(approveCalls.length, 1);
    assert.equal(approveCalls[0].job.status, "ready_for_review");
    assert.equal(approveCalls[0].message, "Send before 5 PM");
    assert.equal(approveCalls[0].job.customerSignOff, null);
  } finally {
    Date.now = originalNow;
    if (renderer) {
      await act(async () => {
        renderer.unmount();
      });
    }
  }
});
