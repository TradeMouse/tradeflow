import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Animated,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import * as ImagePicker from "expo-image-picker";
import { TRADE_TYPE_OPTIONS } from "../jobs/create-job-draft";
import { buildCustomerHistoryEntries } from "../jobs/customer-history";
import { buildVendorPricingLookupUrl } from "../jobs/vendor-pricing";
import {
  describeJobSchedule,
  formatScheduleDateKey
} from "../jobs/scheduling.js";
import {
  JobDetailActionPanel,
  JobDetailCaptureSection,
  JobDetailConsentSection,
  JobDetailDeliverySection,
  JobDetailDepositPanel,
  JobDetailHeroPanel,
  JobDetailStatusStack
} from "./job-detail-components.js";
import { inferAudioMimeType } from "../utils/audio-mime.js";
import {
  buildEditableJobUpdate,
  canSendEstimate,
  createEditableJobForm,
  hasEstimateRevisionChanges,
  hasSuccessfulDelivery,
  isEstimateRevisionCandidate,
  isJobSendRetryable,
  isPlaceholderCustomerName,
  prepareEstimateRevision
} from "../jobs/job-editing";
import { sanitizeString } from "../utils/sanitize.js";
import { buildDeliveryMetadataView } from "../ui/delivery-metadata.js";

const COLORS = Object.freeze({
  wash: "#eef3ef",
  ink: "#16211d",
  muted: "#66736d",
  line: "#dce4df",
  panel: "#ffffff",
  sidebar: "#17231f",
  sidebarText: "#f7fbf8",
  accent: "#0f766e",
  accentDark: "#0b504b",
  accentWash: "#dbece8",
  goodText: "#136f63",
  goodBg: "rgba(15, 118, 110, 0.11)",
  warnText: "#7a3d06",
  warnBg: "rgba(200, 117, 42, 0.16)"
});

/** Guided field workflow: one step on screen, Next/Back instead of a 6-page swipe pager. */
export const JOB_DETAIL_STEPS = Object.freeze([
  {
    key: "capture",
    label: "Capture",
    description: "Record the job and attach photos."
  },
  {
    key: "details",
    label: "Customer",
    description: "Confirm customer and job details."
  },
  {
    key: "schedule",
    label: "Schedule",
    description: "Pick the service day and assignee."
  },
  {
    key: "estimate",
    label: "Estimate",
    description: "Review line items and the customer message."
  },
  {
    key: "review",
    label: "Review",
    description: "Consent, delivery, and send."
  }
]);

export function normalizeJobDetailStepIndex(index, stepCount = JOB_DETAIL_STEPS.length) {
  const maxIndex = Math.max(0, Number(stepCount || 0) - 1);
  const numericIndex = Number(index);
  if (!Number.isFinite(numericIndex)) {
    return 0;
  }

  return Math.max(0, Math.min(Math.trunc(numericIndex), maxIndex));
}

/** Field techs can revisit completed steps, but cannot skip ahead by tapping the progress rail. */
export function canJumpToJobDetailStep(targetIndex, furthestReachedIndex, stepCount = JOB_DETAIL_STEPS.length) {
  const normalizedTarget = normalizeJobDetailStepIndex(targetIndex, stepCount);
  const normalizedFurthest = normalizeJobDetailStepIndex(furthestReachedIndex, stepCount);
  return normalizedTarget <= normalizedFurthest;
}

export function getJobDetailStepProgress(activeIndex, stepCount = JOB_DETAIL_STEPS.length) {
  const count = Math.max(1, Number(stepCount || 1));
  const normalized = normalizeJobDetailStepIndex(activeIndex, count);
  return (normalized + 1) / count;
}

/** Block leaving Capture while the mic is live or busy stopping/starting. */
export function isJobDetailStepChangeBlocked({
  activeStepKey,
  targetIndex,
  activeIndex,
  isRecording,
  recordingBusy
}) {
  const normalizedTarget = Number(targetIndex);
  const normalizedActive = Number(activeIndex);
  if (
    Number.isFinite(normalizedTarget)
    && Number.isFinite(normalizedActive)
    && normalizedTarget === normalizedActive
  ) {
    return false;
  }

  if (activeStepKey !== "capture") {
    return false;
  }

  return Boolean(isRecording || recordingBusy);
}

const OPERATIONAL_STATUS_OPTIONS = Object.freeze([
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In Progress" },
  { value: "completed", label: "Completed" },
  { value: "needs_follow_up", label: "Needs Follow Up" }
]);

const OPERATIONAL_STATUS_CONTROL_STATUSES = new Set([
  "ready_for_review",
  "approved",
  "customer_signed_off",
  "scheduled",
  "in_progress",
  "completed",
  "needs_follow_up"
]);

export function JobDetailScreen({
  jobs,
  job,
  approving,
  depositLoading,
  errorText,
  queueStatus,
  retryingOfflineQueue,
  mediaBaseUrl,
  mediaHeaders,
  onBack,
  onRefresh,
  onApprove,
  onRequestDeposit,
  onClearJobConflicts,
  onRetryOfflineQueue,
  onSaveJob,
  onOpenConfig,
  onProcessVoiceCapture,
  onAddPhoto,
  processingCapture,
  captureStatusText,
  captureResultText,
  captureReviewState,
  savingJob,
  onClearCaptureReview
}) {
  const lineItemKeySequenceRef = useRef(0);
  const [editForm, setEditForm] = useState(() => createEditableJobFormWithLineItemKeys(job));
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [captureErrorText, setCaptureErrorText] = useState("");
  const [clearingJobConflicts, setClearingJobConflicts] = useState(false);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [furthestStepIndex, setFurthestStepIndex] = useState(0);
  const [depositAmountInput, setDepositAmountInput] = useState("");
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recordingStartedAtRef = useRef(0);
  const screenScrollRef = useRef(null);
  const stepProgressAnim = useRef(new Animated.Value(getJobDetailStepProgress(0))).current;
  const stepCount = JOB_DETAIL_STEPS.length;
  const activeStep = JOB_DETAIL_STEPS[normalizeJobDetailStepIndex(activeStepIndex, stepCount)];
  const captureStepLocked = Boolean(isRecording || recordingBusy);
  const safeJob = useMemo(() => (job && typeof job === "object" ? job : {}), [job]);
  const hasUnsavedEditsRef = useRef(false);

  useEffect(() => {
    // A background event (queue flush, photo attach, another save) can hand
    // us a new job object at any time. Only resync the edit form from it when
    // the tradesperson has no unsaved, in-progress edits -- otherwise a
    // background refresh silently discards customer details, line items, or
    // the customer message that haven't been saved yet.
    if (hasUnsavedEditsRef.current) {
      return;
    }

    setEditForm(createEditableJobFormWithLineItemKeys(safeJob));
  }, [safeJob]);

  useEffect(() => {
    // Switching to a different job entirely should always discard whatever
    // was being edited on the previous job.
    hasUnsavedEditsRef.current = false;
    setEditForm(createEditableJobFormWithLineItemKeys(safeJob));
  }, [safeJob.id]);

  useEffect(() => {
    setActiveStepIndex(0);
    setFurthestStepIndex(0);
    stepProgressAnim.setValue(getJobDetailStepProgress(0, stepCount));
  }, [safeJob.id, stepCount, stepProgressAnim]);

  useEffect(() => {
    Animated.timing(stepProgressAnim, {
      toValue: getJobDetailStepProgress(activeStepIndex, stepCount),
      duration: 220,
      useNativeDriver: false
    }).start();
  }, [activeStepIndex, stepCount, stepProgressAnim]);

  useEffect(() => {
    // One shared ScrollView hosts every step; reset offset so long prior steps
    // do not leave the next step's fields or send actions off-screen.
    screenScrollRef.current?.scrollTo?.({ y: 0, animated: false });
  }, [activeStepIndex]);

  useEffect(() => () => {
    audioRecorder.stop().catch(() => {});
  }, [audioRecorder]);

  const editableJob = useMemo(
    () => buildEditableJobUpdate(safeJob, editForm),
    [editForm, safeJob]
  );

  const total = useMemo(
    () => (Array.isArray(editableJob.lineItems)
      ? editableJob.lineItems.reduce((sum, item) => sum + Number(item?.total || 0), 0)
      : 0),
    [editableJob.lineItems]
  );

  useEffect(() => {
    const existingAmount = Number(safeJob.depositAmount);
    if (Number.isFinite(existingAmount) && existingAmount > 0) {
      setDepositAmountInput(String(existingAmount));
      return;
    }

    const suggested = Math.round(Number(total || 0) * 0.3 * 100) / 100;
    setDepositAmountInput(suggested > 0 ? String(suggested) : "");
  }, [safeJob.id, safeJob.depositAmount, safeJob.depositStatus, total]);

  const latestPhoto = useMemo(() => {
    const photos = Array.isArray(safeJob.photos) ? safeJob.photos : [];
    return photos.length > 0 ? photos[photos.length - 1] : null;
  }, [safeJob.photos]);

  const photoSource = useMemo(() => {
    const photoUrl = sanitizeString(latestPhoto?.url, "");
    if (!isSafePhotoPreviewUrl(photoUrl, mediaBaseUrl)) {
      return null;
    }

    const supportsMediaHeaders = isTrustedMediaUrl(photoUrl, mediaBaseUrl);
    const headers =
      supportsMediaHeaders && mediaHeaders && typeof mediaHeaders === "object"
        ? { ...mediaHeaders }
        : undefined;
    return headers
      ? { uri: photoUrl, headers }
      : { uri: photoUrl };
  }, [latestPhoto?.url, mediaBaseUrl, mediaHeaders]);

  const estimateRevisionCandidate = isEstimateRevisionCandidate(safeJob);
  const hasRevisionChanges = hasEstimateRevisionChanges(safeJob, editableJob);
  const estimateActionJob = estimateRevisionCandidate
    ? prepareEstimateRevision(editableJob)
    : editableJob;
  const retryableSend = isJobSendRetryable(estimateActionJob);
  const pendingConsentDelivery =
    sanitizeString(estimateActionJob?.delivery?.status, "").toLowerCase() === "pending_consent";
  const canSend = canSendEstimate(estimateActionJob);
  const captureDisabled = approving || processingCapture || recordingBusy || captureBusy || savingJob;
  const deliveryMetadata = useMemo(
    () => buildDeliveryMetadataView(safeJob.delivery, safeJob.customerSignOff, safeJob.smsConsent),
    [safeJob.customerSignOff, safeJob.delivery, safeJob.smsConsent]
  );
  const needsSmsConsent = Boolean(
    sanitizeString(editableJob.customer?.phone, "")
    && sanitizeString(safeJob.smsConsent?.status, "") !== "approved"
  );
  const customerHistoryEntries = useMemo(
    () => buildCustomerHistoryEntries(jobs, editableJob),
    [editableJob, jobs]
  );
  const scheduleSummary = useMemo(
    () => describeJobSchedule(editableJob),
    [editableJob]
  );
  const hasDeliveryMetadata = Boolean(safeJob.delivery && typeof safeJob.delivery === "object");
  const pendingQueueCount = Math.max(0, Number(queueStatus?.pendingCount || 0));
  const conflictQueueCount = Math.max(0, Number(queueStatus?.conflictCount || 0));
  const hasQueuedOperations = pendingQueueCount > 0 || conflictQueueCount > 0;
  const conflictErrorText = sanitizeString(queueStatus?.latestConflictError, "");
  const queueRetryHint = sanitizeString(queueStatus?.retryHint, "");
  const successfulDelivery = hasSuccessfulDelivery(safeJob);
  const activeWorkflowState = useMemo(() => {
    if (processingCapture) {
      return {
        title: "Applying your recorded changes",
        body: captureStatusText || "Tradeflow is turning the voice note into editable job updates.",
        steps: [
          "Transcribing the recording",
          "Updating the job fields",
          "Refreshing the saved draft"
        ]
      };
    }

    if (savingJob) {
      return {
        title: "Saving your edits",
        body: "Tradeflow is writing the latest updates to the job and keeping the record in sync.",
        steps: [
          "Applying your edits",
          "Saving the updated job",
          "Refreshing the screen"
        ]
      };
    }

    if (approving) {
      return {
        title: "Sending the estimate",
        body: "Tradeflow is recording the final details and sending the estimate to the customer.",
        steps: [
          "Preparing the send",
          "Recording delivery details",
          "Saving the sent estimate"
        ]
      };
    }

    return null;
  }, [approving, captureStatusText, processingCapture, savingJob]);

  function updateFormField(field, value) {
    hasUnsavedEditsRef.current = true;
    setEditForm((current) => ({
      ...current,
      [field]: value
    }));
  }

  function updateLineItem(index, field, value) {
    hasUnsavedEditsRef.current = true;
    setEditForm((current) => ({
      ...current,
      lineItems: current.lineItems.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item
      )
    }));
  }

  function addLineItem() {
    hasUnsavedEditsRef.current = true;
    setEditForm((current) => ({
      ...current,
      lineItems: [
        ...current.lineItems,
        createBlankLineItemForm()
      ]
    }));
  }

  function removeLineItem(index) {
    hasUnsavedEditsRef.current = true;
    setEditForm((current) => ({
      ...current,
      lineItems: current.lineItems.filter((_, itemIndex) => itemIndex !== index)
    }));
  }

  function goToStep(index) {
    const normalizedIndex = normalizeJobDetailStepIndex(index, stepCount);
    if (!canJumpToJobDetailStep(normalizedIndex, furthestStepIndex, stepCount)) {
      return;
    }

    if (isJobDetailStepChangeBlocked({
      activeStepKey: activeStep?.key,
      targetIndex: normalizedIndex,
      activeIndex: activeStepIndex,
      isRecording,
      recordingBusy
    })) {
      return;
    }

    setActiveStepIndex(normalizedIndex);
  }

  function handleStepBack() {
    if (activeStepIndex <= 0) {
      return;
    }

    const previousIndex = activeStepIndex - 1;
    if (isJobDetailStepChangeBlocked({
      activeStepKey: activeStep?.key,
      targetIndex: previousIndex,
      activeIndex: activeStepIndex,
      isRecording,
      recordingBusy
    })) {
      return;
    }

    setActiveStepIndex(previousIndex);
  }

  function handleStepNext() {
    if (activeStepIndex >= stepCount - 1) {
      return;
    }

    const nextIndex = activeStepIndex + 1;
    if (isJobDetailStepChangeBlocked({
      activeStepKey: activeStep?.key,
      targetIndex: nextIndex,
      activeIndex: activeStepIndex,
      isRecording,
      recordingBusy
    })) {
      return;
    }

    setActiveStepIndex(nextIndex);
    setFurthestStepIndex((current) => Math.max(current, nextIndex));
  }

  function createEditableJobFormWithLineItemKeys(sourceJob) {
    const form = createEditableJobForm(sourceJob);
    return {
      ...form,
      lineItems: form.lineItems.map((item) => ensureLineItemEditKey(item))
    };
  }

  function ensureLineItemEditKey(item) {
    if (sanitizeString(item?._editKey, "")) {
      return item;
    }

    return {
      ...item,
      _editKey: createLineItemEditKey()
    };
  }

  function createBlankLineItemForm() {
    return {
      _editKey: createLineItemEditKey(),
      description: "",
      quantity: "1",
      unitPrice: "0"
    };
  }

  function createLineItemEditKey() {
    lineItemKeySequenceRef.current += 1;
    return `line-item-${lineItemKeySequenceRef.current}`;
  }

  async function handleVendorPricingLookup(lineItem) {
    const lookupUrl = buildVendorPricingLookupUrl({
      tradeType: editableJob.tradeType,
      lineItemDescription: lineItem?.description
    });

    try {
      await Linking.openURL(lookupUrl);
    } catch {
      Alert.alert(
        "Supplier pricing",
        "Tradeflow could not open the browser lookup. Enter the price manually or try again."
      );
    }
  }

  async function handleSaveChanges() {
    if (!onSaveJob) {
      return;
    }

    const result = await onSaveJob(
      estimateRevisionCandidate && hasRevisionChanges
        ? estimateActionJob
        : editableJob
    );

    if (result) {
      // The edits just submitted are now the source of truth, so it's safe
      // to resync the form the next time a job update comes back in.
      hasUnsavedEditsRef.current = false;
    }
  }

  async function handleClearConflicts() {
    if (!onClearJobConflicts || !safeJob.id) {
      return;
    }

    setClearingJobConflicts(true);
    try {
      const removedCount = await onClearJobConflicts(safeJob.id);
      if (removedCount > 0) {
        const label = removedCount === 1 ? "1 conflict" : `${removedCount} conflicts`;
        Alert.alert("Queue Updated", `Cleared ${label} for this job.`);
        return;
      }

      Alert.alert("Queue Updated", "No conflict entries were found for this job.");
    } finally {
      setClearingJobConflicts(false);
    }
  }

  async function handleToggleRecording() {
    if (!onProcessVoiceCapture) {
      return;
    }

    if (isRecording) {
      await stopRecordingAndProcess();
      return;
    }

    await startRecording();
  }

  async function startRecording() {
    setCaptureErrorText("");
    setRecordingBusy(true);

    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Microphone permission is required to record voice notes.");
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true
      });

      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
      recordingStartedAtRef.current = Date.now();
      setIsRecording(true);
    } catch {
      setCaptureErrorText("Could not start audio recording. Check microphone permission and retry.");
      setIsRecording(false);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    } finally {
      setRecordingBusy(false);
    }
  }

  async function stopRecordingAndProcess() {
    setCaptureErrorText("");
    setRecordingBusy(true);

    try {
      const recording = audioRecorder;
      if (!recording) {
        throw new Error("Recording session was not initialized.");
      }

      const minRecordingDurationMs = 1000;
      const elapsedMs = Math.max(0, Date.now() - Number(recordingStartedAtRef.current || 0));
      if (elapsedMs < minRecordingDurationMs) {
        await new Promise((resolve) => setTimeout(resolve, minRecordingDurationMs - elapsedMs));
      }

      try {
        await recording.stop();
      } catch (error) {
        const normalizedMessage = sanitizeString(error?.message, "").toLowerCase();
        if (normalizedMessage.includes("e_audio_nodata") || normalizedMessage.includes("no data")) {
          throw new Error("Recording was too short. Record for at least one second and try again.");
        }
        throw error;
      }
      const uri = sanitizeString(recording.uri, "");

      recordingStartedAtRef.current = 0;
      setIsRecording(false);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});

      if (!uri) {
        throw new Error("Voice recording file could not be resolved.");
      }

      await onProcessVoiceCapture({
        job: editableJob,
        uri,
        mimeType: inferAudioMimeType(uri),
        durationMillis: Number(elapsedMs || 0)
      });
    } catch (error) {
      recordingStartedAtRef.current = 0;
      setIsRecording(false);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      setCaptureErrorText(
        sanitizeString(error?.message, "Could not process voice recording. Try recording again.")
      );
    } finally {
      setRecordingBusy(false);
    }
  }

  async function handleCapturePhoto() {
    if (!onAddPhoto) {
      return;
    }

    setCaptureErrorText("");
    setCaptureBusy(true);

    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Camera permission is required to capture photos.");
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        quality: 0.7,
        allowsEditing: false
      });

      if (result.canceled) {
        return;
      }

      const asset = Array.isArray(result.assets) ? result.assets[0] : null;
      if (!asset?.uri) {
        throw new Error("Camera did not return an image.");
      }

      await onAddPhoto({
        uri: asset.uri,
        width: Number(asset.width || 0),
        height: Number(asset.height || 0)
      });
    } catch {
      setCaptureErrorText("Could not capture photo. Check camera permission and retry.");
    } finally {
      setCaptureBusy(false);
    }
  }

  async function handlePickPhoto() {
    if (!onAddPhoto) {
      return;
    }

    setCaptureErrorText("");
    setCaptureBusy(true);

    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Photo library permission is required to attach photos.");
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.7,
        allowsEditing: false
      });

      if (result.canceled) {
        return;
      }

      const asset = Array.isArray(result.assets) ? result.assets[0] : null;
      if (!asset?.uri) {
        throw new Error("Photo picker did not return an image.");
      }

      await onAddPhoto({
        uri: asset.uri,
        width: Number(asset.width || 0),
        height: Number(asset.height || 0)
      });
    } catch {
      setCaptureErrorText("Could not select photo. Check photo permission and retry.");
    } finally {
      setCaptureBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={Platform.OS === "ios" ? 24 : 0}
      style={styles.screen}
    >
      <ScrollView
        ref={screenScrollRef}
        contentContainerStyle={styles.screenContent}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <JobDetailHeroPanel
          customerTitle={editForm.customerName || (isPlaceholderCustomerName(safeJob.customer?.name) ? "New customer" : "Customer")}
          tradeTypeLabel={editableJob.tradeType || "General service"}
          scheduleLabel={scheduleSummary.label}
          statusLabel={toReadableStatus(editableJob.status || safeJob.status, safeJob.delivery, safeJob.smsConsent)}
          laborRateLabel={`Labor rate $${Number(editableJob.laborRate || 0).toFixed(2)}/hr`}
          onBack={onBack}
          onRefresh={onRefresh}
          onOpenConfig={onOpenConfig}
        />

        <JobDetailStatusStack
          activeWorkflowState={activeWorkflowState}
          errorText={errorText}
          captureErrorText={captureErrorText}
          captureStatusText={captureStatusText}
          captureResultText={captureResultText}
          captureReviewState={captureReviewState}
          onClearCaptureReview={onClearCaptureReview}
          hasQueuedOperations={hasQueuedOperations}
          pendingQueueCount={pendingQueueCount}
          conflictQueueCount={conflictQueueCount}
          conflictErrorText={conflictErrorText}
          queueRetryHint={queueRetryHint}
          retryingOfflineQueue={retryingOfflineQueue}
          clearingJobConflicts={clearingJobConflicts}
          onClearConflicts={handleClearConflicts}
          onRetryOfflineQueue={onRetryOfflineQueue}
          jobId={safeJob.id}
        />

        <StepProgressHeader
          activeIndex={activeStepIndex}
          furthestIndex={furthestStepIndex}
          steps={JOB_DETAIL_STEPS}
          progressAnim={stepProgressAnim}
          navigationLocked={captureStepLocked}
          onJump={goToStep}
        />

        <View style={styles.stepShell}>
          {activeStep?.key === "capture" ? (
            <>
              <Text style={styles.pageLead}>
                Start here. Record the update, then continue to review what changed.
              </Text>
              <JobDetailCaptureSection
                captureDisabled={captureDisabled}
                isRecording={isRecording}
                recordingBusy={recordingBusy}
                captureBusy={captureBusy}
                processingCapture={processingCapture}
                savingJob={savingJob}
                approving={approving}
                onToggleRecording={handleToggleRecording}
                onCapturePhoto={handleCapturePhoto}
                onPickPhoto={handlePickPhoto}
                photoSource={photoSource}
                latestPhotoName={latestPhoto?.name || "Latest photo"}
              />
            </>
          ) : null}

          {activeStep?.key === "details" ? (
            <Section title="Customer & Job Details">
              <Text style={styles.inputLabel}>Customer Name</Text>
              <TextInput
                autoCapitalize="words"
                onChangeText={(value) => updateFormField("customerName", value)}
                placeholder="Customer name"
                placeholderTextColor="#8a9892"
                style={styles.input}
                value={editForm.customerName}
              />

              <Text style={styles.inputLabel}>Phone</Text>
              <TextInput
                keyboardType="phone-pad"
                onChangeText={(value) => updateFormField("customerPhone", value)}
                placeholder="Phone number"
                placeholderTextColor="#8a9892"
                style={styles.input}
                value={editForm.customerPhone}
              />

              <Text style={styles.inputLabel}>Email</Text>
              <TextInput
                autoCapitalize="none"
                keyboardType="email-address"
                onChangeText={(value) => updateFormField("customerEmail", value)}
                placeholder="Email address"
                placeholderTextColor="#8a9892"
                style={styles.input}
                value={editForm.customerEmail}
              />

              <Text style={styles.inputLabel}>Job Location</Text>
              <TextInput
                multiline
                onChangeText={(value) => updateFormField("customerAddress", value)}
                placeholder="Street address or site location"
                placeholderTextColor="#8a9892"
                style={[styles.input, styles.compactTextArea]}
                textAlignVertical="top"
                value={editForm.customerAddress}
              />

              <Text style={styles.inputLabel}>Trade</Text>
              <View style={styles.choiceRow}>
                {TRADE_TYPE_OPTIONS.map((option) => (
                  <Pressable
                    key={option.value}
                    onPress={() => updateFormField("tradeType", option.value)}
                    style={({ pressed }) => [
                      styles.choiceChip,
                      editForm.tradeType === option.value && styles.choiceChipSelected,
                      pressed && styles.buttonPressed
                    ]}
                  >
                    <Text
                      style={[
                        styles.choiceChipText,
                        editForm.tradeType === option.value && styles.choiceChipTextSelected
                      ]}
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.inputLabel}>Labor Rate</Text>
              <TextInput
                keyboardType="decimal-pad"
                onChangeText={(value) => updateFormField("laborRate", value)}
                placeholder="Hourly rate"
                placeholderTextColor="#8a9892"
                style={styles.input}
                value={editForm.laborRate}
              />
            </Section>
          ) : null}

          {activeStep?.key === "schedule" ? (
            <Section title="Schedule & History">
              <Text style={styles.bodyTextMuted}>
                Pick a service day and owner so the crew knows what to dispatch next.
              </Text>

              <Text style={styles.inputLabel}>Scheduled Date</Text>
              <TextInput
                autoCapitalize="none"
                onChangeText={(value) => updateFormField("scheduledFor", value)}
                placeholder="YYYY-MM-DD"
                placeholderTextColor="#8a9892"
                style={styles.input}
                value={editForm.scheduledFor}
              />

              <View style={styles.choiceRow}>
                <Pressable
                  onPress={() => updateFormField("scheduledFor", formatScheduleDateKey(new Date()))}
                  style={({ pressed }) => [styles.choiceChip, pressed && styles.buttonPressed]}
                >
                  <Text style={styles.choiceChipText}>Today</Text>
                </Pressable>
                <Pressable
                  onPress={() => updateFormField("scheduledFor", formatScheduleDateKey(addDays(new Date(), 1)))}
                  style={({ pressed }) => [styles.choiceChip, pressed && styles.buttonPressed]}
                >
                  <Text style={styles.choiceChipText}>Tomorrow</Text>
                </Pressable>
                <Pressable
                  onPress={() => updateFormField("scheduledFor", "")}
                  style={({ pressed }) => [styles.choiceChip, pressed && styles.buttonPressed]}
                >
                  <Text style={styles.choiceChipText}>Clear</Text>
                </Pressable>
              </View>

              <Text style={styles.inputLabel}>Assigned To</Text>
              <TextInput
                autoCapitalize="words"
                onChangeText={(value) => updateFormField("assignedTo", value)}
                placeholder="Dispatcher, tech, or crew"
                placeholderTextColor="#8a9892"
                style={styles.input}
                value={editForm.assignedTo}
              />

              {canShowOperationalStatusControls(editForm.status || safeJob.status) ? (
                <>
                  <Text style={styles.inputLabel}>Job Status</Text>
                  <Text style={styles.bodyTextMuted}>
                    Move the job through dispatch once the estimate is ready or already in the field.
                  </Text>
                  <View style={styles.choiceRow}>
                    {OPERATIONAL_STATUS_OPTIONS.map((option) => {
                      const selected = (editForm.status || safeJob.status) === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          accessibilityLabel={`Set job status to ${option.label}`}
                          accessibilityRole="button"
                          onPress={() => updateFormField("status", option.value)}
                          style={({ pressed }) => [
                            styles.choiceChip,
                            selected && styles.choiceChipSelected,
                            pressed && styles.buttonPressed
                          ]}
                        >
                          <Text
                            style={[
                              styles.choiceChipText,
                              selected && styles.choiceChipTextSelected
                            ]}
                          >
                            {option.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : null}

              <Text style={styles.bodyTextMuted}>
                Voice tip: say "schedule for 2026-06-30" or "assign to Mike" to update this section.
              </Text>

              <Text style={styles.inputLabel}>Recent Customer History</Text>
              {customerHistoryEntries.length > 0 ? (
                <View style={styles.historyList}>
                  {customerHistoryEntries.map(({ job: historyJob, matchLabel }) => (
                    <View key={historyJob.id} style={styles.historyCard}>
                      <View style={styles.historyCardHeader}>
                        <View style={styles.historyCardHeaderText}>
                          <Text style={styles.historyCardTitle}>{historyJob.tradeType || "Service"}</Text>
                          <Text style={styles.historyCardMeta}>{formatHistoryDate(historyJob.createdAt)}</Text>
                        </View>
                        <Text style={styles.historyCardPill}>{toReadableStatus(historyJob.status, historyJob.delivery)}</Text>
                      </View>

                      {historyJob.summary ? (
                        <Text style={styles.historyCardSummary} numberOfLines={3}>
                          {historyJob.summary}
                        </Text>
                      ) : (
                        <Text style={styles.historyCardSummaryMuted}>No summary was recorded for this job.</Text>
                      )}

                      <Text style={styles.historyCardMatch}>{matchLabel}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <View style={styles.historyEmptyCard}>
                  <Text style={styles.historyEmptyTitle}>No earlier jobs found</Text>
                  <Text style={styles.historyEmptyText}>
                    Once this customer has more completed work, the recent jobs will appear here for quick reference.
                  </Text>
                </View>
              )}
            </Section>
          ) : null}

          {activeStep?.key === "estimate" ? (
            <Section title="Estimate">
              <Text style={styles.bodyTextMuted}>
                Keep the summary compact, keep the line items legible, and preserve the customer-facing message exactly as it will be sent.
              </Text>

              <Text style={styles.inputLabel}>Customer Message</Text>
              <TextInput
                multiline
                onChangeText={(value) => updateFormField("customerMessage", value)}
                placeholder="Message shown to the customer"
                placeholderTextColor="#8a9892"
                style={styles.textArea}
                value={editForm.customerMessage}
              />

              <Text style={styles.bodyTextMuted}>
                This note is shown to the customer when you send the estimate.
              </Text>

              <Text style={styles.inputLabel}>Estimate Items</Text>
              {editForm.lineItems.length === 0 ? (
                <Text style={styles.bodyText}>No estimate items yet.</Text>
              ) : (
                <View>
                  {editForm.lineItems.map((item, index) => (
                    <View key={item._editKey || `line-item-${index}`} style={styles.lineItemRow}>
                      <TextInput
                        onChangeText={(value) => updateLineItem(index, "description", value)}
                        placeholder="Description"
                        placeholderTextColor="#8a9892"
                        style={styles.input}
                        value={item.description}
                      />
                      <View style={styles.lineItemNumberRow}>
                        <TextInput
                          keyboardType="decimal-pad"
                          onChangeText={(value) => updateLineItem(index, "quantity", value)}
                          placeholder="Qty"
                          placeholderTextColor="#8a9892"
                          style={[styles.input, styles.numberInput]}
                          value={item.quantity}
                        />
                        <TextInput
                          keyboardType="decimal-pad"
                          onChangeText={(value) => updateLineItem(index, "unitPrice", value)}
                          placeholder="Price"
                          placeholderTextColor="#8a9892"
                          style={[styles.input, styles.numberInput]}
                          value={item.unitPrice}
                        />
                        <Pressable
                          onPress={() => removeLineItem(index)}
                          style={({ pressed }) => [styles.removeButton, pressed && styles.buttonPressed]}
                        >
                          <Text style={styles.removeButtonText}>Remove</Text>
                        </Pressable>
                      </View>
                      <View style={styles.lineItemActionRow}>
                        <Pressable
                          onPress={() => handleVendorPricingLookup(item)}
                          style={({ pressed }) => [styles.lookupButton, pressed && styles.buttonPressed]}
                        >
                          <Text style={styles.lookupButtonText}>Lookup supplier pricing</Text>
                        </Pressable>
                        <Text style={styles.lookupHintText}>
                          Opens a browser search for this item while keeping manual price entry available.
                        </Text>
                      </View>
                    </View>
                  ))}
                  <Text style={styles.totalText}>Estimated total ${total.toFixed(2)}</Text>
                </View>
              )}
              <Text style={styles.bodyTextMuted}>
                Supplier lookup is optional. You can always type the price manually instead.
              </Text>
              <Pressable onPress={addLineItem} style={({ pressed }) => [styles.addButton, pressed && styles.buttonPressed]}>
                <Text style={styles.addButtonText}>Add Estimate Item</Text>
              </Pressable>
            </Section>
          ) : null}

          {activeStep?.key === "review" ? (
            <>
              <JobDetailConsentSection
                deliveryMetadata={deliveryMetadata}
              />
              <JobDetailDeliverySection deliveryMetadata={deliveryMetadata} hasDeliveryMetadata={hasDeliveryMetadata} />
              <JobDetailDepositPanel
                canRequestDeposit={
                  safeJob.status === "approved" || safeJob.status === "customer_signed_off"
                }
                depositAmount={depositAmountInput}
                depositStatus={sanitizeString(safeJob.depositStatus, "") || "none"}
                depositCheckoutUrl={sanitizeString(safeJob.depositCheckoutUrl, "")}
                depositLoading={Boolean(depositLoading)}
                onDepositAmountChange={setDepositAmountInput}
                onRequestDepositPress={() => {
                  if (typeof onRequestDeposit !== "function") {
                    return;
                  }
                  const amount = Number(depositAmountInput);
                  void onRequestDeposit(safeJob, Number.isFinite(amount) ? amount : undefined);
                }}
                onOpenCheckoutPress={() => {
                  const checkoutUrl = sanitizeString(safeJob.depositCheckoutUrl, "");
                  if (!checkoutUrl) {
                    return;
                  }
                  void Linking.openURL(checkoutUrl);
                }}
              />
              <JobDetailActionPanel
                savingJob={savingJob}
                approving={approving}
                processingCapture={processingCapture}
                canSend={canSend}
                retryableSend={retryableSend}
                pendingConsentDelivery={pendingConsentDelivery}
                hasSuccessfulDelivery={successfulDelivery}
                revisionCandidate={estimateRevisionCandidate}
                hasRevisionChanges={hasRevisionChanges}
                needsSmsConsent={needsSmsConsent}
                onSavePress={handleSaveChanges}
                onApprovePress={() => onApprove(estimateActionJob, editForm.customerMessage)}
              />
            </>
          ) : null}

          <StepNavFooter
            activeIndex={activeStepIndex}
            stepCount={stepCount}
            nextDisabled={captureStepLocked}
            onBack={handleStepBack}
            onNext={handleStepNext}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Section({ title, children }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function StepProgressHeader({ activeIndex, furthestIndex, steps, progressAnim, navigationLocked, onJump }) {
  const stepCount = Array.isArray(steps) ? steps.length : 0;
  const currentStep = steps?.[activeIndex];

  return (
    <View style={styles.stepProgressCard}>
      <View style={styles.stepProgressHeader}>
        <View style={styles.stepProgressHeaderText}>
          <Text style={styles.stepProgressEyebrow}>Job workflow</Text>
          <Text style={styles.stepProgressTitle}>
            {currentStep?.label || "Step"} · {activeIndex + 1} of {stepCount}
          </Text>
          <Text style={styles.stepProgressHint}>
            {navigationLocked
              ? "Stop recording before leaving Capture."
              : (currentStep?.description || "Continue through each step to send.")}
          </Text>
        </View>
      </View>

      <View style={styles.stepProgressTrack}>
        <Animated.View
          style={[
            styles.stepProgressFill,
            {
              width: progressAnim.interpolate({
                inputRange: [0, 1],
                outputRange: ["0%", "100%"]
              })
            }
          ]}
        />
      </View>

      <View style={styles.stepProgressRail}>
        {steps.map((step, index) => {
          const selected = index === activeIndex;
          const reachable = selected
            || (
              !navigationLocked
              && canJumpToJobDetailStep(index, furthestIndex, stepCount)
            );
          return (
            <Pressable
              key={step.key}
              accessibilityRole="button"
              accessibilityState={{ selected, disabled: !reachable }}
              accessibilityLabel={`${index + 1}. ${step.label}. ${step.description}`}
              disabled={!reachable}
              onPress={() => onJump(index)}
              style={({ pressed }) => [
                styles.stepDot,
                selected && styles.stepDotSelected,
                !reachable && styles.stepDotLocked,
                pressed && reachable && styles.buttonPressed
              ]}
            >
              <Text style={[styles.stepDotText, selected && styles.stepDotTextSelected]}>
                {index + 1}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function StepNavFooter({ activeIndex, stepCount, nextDisabled, onBack, onNext }) {
  const isFirst = activeIndex <= 0;
  const isLast = activeIndex >= stepCount - 1;
  const nextIsDisabled = Boolean(nextDisabled);

  return (
    <View style={styles.stepNavRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Previous step"
        disabled={isFirst}
        onPress={onBack}
        style={({ pressed }) => [
          styles.stepNavButton,
          styles.stepNavBackButton,
          isFirst && styles.buttonDisabled,
          pressed && !isFirst && styles.buttonPressed
        ]}
      >
        <Text style={styles.stepNavBackText}>Previous</Text>
      </Pressable>

      {isLast ? (
        <View style={styles.stepNavEndHint}>
          <Text style={styles.stepNavEndHintText}>Review and send below</Text>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next step"
          disabled={nextIsDisabled}
          onPress={onNext}
          style={({ pressed }) => [
            styles.stepNavButton,
            styles.stepNavNextButton,
            nextIsDisabled && styles.buttonDisabled,
            pressed && !nextIsDisabled && styles.buttonPressed
          ]}
        >
          <Text style={styles.stepNavNextText}>Next</Text>
        </Pressable>
      )}
    </View>
  );
}

export function formatHistoryDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "Date unavailable";
  }

  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

export function toReadableStatus(status, delivery, smsConsent) {
  switch (status) {
    case "draft":
      return "Draft";
    case "recording_added":
      return "Voice Added";
    case "transcribing":
      return "Transcribing";
    case "extracting":
      return "Building Draft";
    case "ready_for_review":
      return "Ready to Send";
    case "approved":
      if (sanitizeString(smsConsent?.status, "") === "requested" || sanitizeString(delivery?.status, "") === "pending_consent") {
        return "Consent Requested";
      }
      return hasSuccessfulDelivery({ delivery }) ? "Sent" : "Send Pending";
    case "customer_signed_off":
      return "Customer Signed Off";
    case "scheduled":
      return "Scheduled";
    case "in_progress":
      return "In Progress";
    case "completed":
      return "Completed";
    case "needs_follow_up":
      return "Needs Follow Up";
    default:
      return "In Progress";
  }
}

export function canShowOperationalStatusControls(status) {
  return OPERATIONAL_STATUS_CONTROL_STATUSES.has(sanitizeString(status, ""));
}

export function toReadableDeliveryStatus(status) {
  switch (status) {
    case "sent":
      return "Sent";
    case "failed":
      return "Not Sent";
    case "partial":
      return "Partially Sent";
    default:
      return "In Progress";
  }
}

export function toReadableChannel(channel) {
  switch (channel) {
    case "sms":
      return "Text Message";
    case "email":
      return "Email";
    case "multi":
      return "Multi-channel";
    default:
      return "Direct Message";
  }
}

export function addDays(date, days) {
  const base = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(base.getTime())) {
    return new Date();
  }

  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

export function isSafePhotoPreviewUrl(photoUrl, mediaBaseUrl) {
  if (!photoUrl) {
    return false;
  }

  if (isTrustedMediaUrl(photoUrl, mediaBaseUrl)) {
    return true;
  }

  const localUrlPattern = /^(file|content|ph|assets-library):/i;
  return localUrlPattern.test(photoUrl);
}

export function isTrustedMediaUrl(photoUrl, mediaBaseUrl) {
  const rawPhotoUrl = sanitizeString(photoUrl, "");
  const rawMediaBaseUrl = sanitizeString(mediaBaseUrl, "");
  if (!rawPhotoUrl || !rawMediaBaseUrl) {
    return false;
  }

  try {
    const photo = new URL(rawPhotoUrl);
    const mediaBase = new URL(rawMediaBaseUrl);
    return photo.origin === mediaBase.origin && photo.pathname.startsWith("/api/media/");
  } catch {
    return false;
  }
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: COLORS.wash,
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 28,
    paddingBottom: 0
  },
  screenContent: {
    paddingBottom: 88
  },
  stepProgressCard: {
    backgroundColor: "#f8fbf9",
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    marginTop: 12,
    paddingTop: 12,
    paddingBottom: 12,
    paddingHorizontal: 12
  },
  stepProgressHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between"
  },
  stepProgressHeaderText: {
    flex: 1
  },
  stepProgressEyebrow: {
    color: COLORS.accentDark,
    fontSize: 11,
    fontWeight: "800",
    textTransform: "uppercase",
    marginBottom: 2
  },
  stepProgressTitle: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: "800"
  },
  stepProgressHint: {
    color: COLORS.muted,
    marginTop: 4,
    fontSize: 12,
    lineHeight: 16
  },
  stepProgressTrack: {
    marginTop: 12,
    height: 6,
    borderRadius: 999,
    backgroundColor: COLORS.line,
    overflow: "hidden"
  },
  stepProgressFill: {
    height: 6,
    borderRadius: 999,
    backgroundColor: COLORS.accent
  },
  stepProgressRail: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12
  },
  stepDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.panel,
    alignItems: "center",
    justifyContent: "center"
  },
  stepDotSelected: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.sidebar
  },
  stepDotLocked: {
    opacity: 0.45
  },
  stepDotText: {
    color: COLORS.accentDark,
    fontSize: 12,
    fontWeight: "800"
  },
  stepDotTextSelected: {
    color: COLORS.sidebarText
  },
  stepShell: {
    marginTop: 10,
    paddingBottom: 4
  },
  stepNavRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 16,
    marginBottom: 8
  },
  stepNavButton: {
    minWidth: 112,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    alignItems: "center"
  },
  stepNavBackButton: {
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.line
  },
  stepNavNextButton: {
    backgroundColor: COLORS.accent
  },
  stepNavBackText: {
    color: COLORS.ink,
    fontWeight: "700"
  },
  stepNavNextText: {
    color: "#ffffff",
    fontWeight: "700"
  },
  stepNavEndHint: {
    flex: 1,
    marginLeft: 12,
    alignItems: "flex-end"
  },
  stepNavEndHintText: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: "600"
  },
  pageLead: {
    color: COLORS.accentDark,
    fontWeight: "600",
    lineHeight: 18,
    marginTop: 2,
    marginBottom: 10,
    paddingHorizontal: 4,
    fontSize: 12
  },
  heroPanel: {
    backgroundColor: COLORS.sidebar,
    borderRadius: 14,
    padding: 16
  },
  heroTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start"
  },
  eyebrow: {
    color: "#8ad8d2",
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase",
    marginBottom: 2
  },
  title: {
    color: COLORS.sidebarText,
    fontSize: 24,
    fontWeight: "700"
  },
  heroMeta: {
    color: "#b8c5bf",
    marginTop: 2
  },
  heroScheduleMeta: {
    color: "#dbece8",
    marginTop: 4,
    fontWeight: "600"
  },
  stagePill: {
    borderRadius: 8,
    backgroundColor: COLORS.accentDark,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginLeft: 12
  },
  stagePillText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 12
  },
  actionRow: {
    flexDirection: "row",
    marginTop: 12
  },
  heroActionButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginRight: 8
  },
  heroActionText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  rateMeta: {
    color: "#b8c5bf",
    marginTop: 10
  },
  workflowBanner: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "flex-start",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#8bb8b1",
    backgroundColor: "rgba(15, 118, 110, 0.08)",
    paddingHorizontal: 12,
    paddingVertical: 12
  },
  workflowBannerContent: {
    flex: 1,
    marginLeft: 10
  },
  workflowBannerTitle: {
    color: COLORS.accentDark,
    fontWeight: "800",
    fontSize: 15
  },
  workflowBannerText: {
    color: COLORS.accentDark,
    lineHeight: 19,
    marginTop: 4
  },
  workflowBannerSteps: {
    marginTop: 8
  },
  workflowBannerStepText: {
    color: COLORS.muted,
    fontSize: 12,
    marginTop: 2
  },
  warningBanner: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d59b5f",
    backgroundColor: COLORS.warnBg,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  warningText: {
    color: COLORS.warnText
  },
  progressBanner: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#8bb8b1",
    backgroundColor: "rgba(15, 118, 110, 0.11)",
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  progressText: {
    color: COLORS.accentDark,
    marginLeft: 8
  },
  successBanner: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#8bb8b1",
    backgroundColor: COLORS.goodBg,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  successText: {
    color: COLORS.goodText
  },
  reviewBanner: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#d5b866",
    backgroundColor: "rgba(232, 204, 118, 0.2)",
    paddingHorizontal: 12,
    paddingVertical: 12
  },
  reviewBannerHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between"
  },
  reviewBannerHeaderText: {
    flex: 1,
    paddingRight: 10
  },
  reviewBannerTitle: {
    color: "#7a4c00",
    fontWeight: "800",
    fontSize: 15
  },
  reviewBannerText: {
    color: "#7a4c00",
    marginTop: 4,
    lineHeight: 19
  },
  reviewPill: {
    borderRadius: 999,
    backgroundColor: "rgba(122, 76, 0, 0.12)",
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  reviewPillText: {
    color: "#7a4c00",
    fontSize: 12,
    fontWeight: "800"
  },
  reviewChangeList: {
    marginTop: 10
  },
  reviewChangeText: {
    color: COLORS.ink,
    marginTop: 3,
    fontWeight: "600"
  },
  reviewDismissButton: {
    alignSelf: "flex-start",
    borderRadius: 8,
    backgroundColor: "#fff6d8",
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 10
  },
  reviewDismissText: {
    color: "#7a4c00",
    fontWeight: "800"
  },
  queueBanner: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#8bb8b1",
    backgroundColor: "rgba(15, 118, 110, 0.11)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  queueBannerContent: {
    flex: 1,
    marginRight: 12
  },
  queueBannerActions: {
    minWidth: 120,
    alignItems: "stretch"
  },
  queueBannerTitle: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  queueBannerText: {
    color: COLORS.accentDark,
    marginTop: 2
  },
  queueConflictTitle: {
    color: COLORS.warnText,
    marginTop: 4,
    fontWeight: "700"
  },
  queueConflictText: {
    color: COLORS.warnText,
    marginTop: 2
  },
  queueHintText: {
    color: COLORS.accentDark,
    marginTop: 4,
    fontSize: 12
  },
  queueRetryButton: {
    borderRadius: 8,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  queueClearButton: {
    borderRadius: 8,
    backgroundColor: "rgba(200, 117, 42, 0.2)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8
  },
  queueRetryText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  queueClearText: {
    color: COLORS.warnText,
    fontWeight: "700"
  },
  section: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    marginTop: 10,
    padding: 12
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 8
  },
  bodyText: {
    color: COLORS.ink,
    lineHeight: 20
  },
  bodyTextMuted: {
    color: COLORS.muted,
    marginTop: 2
  },
  historyList: {
    marginTop: 10
  },
  historyCard: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#f8fbfa",
    padding: 10,
    marginTop: 8
  },
  historyCardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12
  },
  historyCardHeaderText: {
    flex: 1
  },
  historyCardTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: "700"
  },
  historyCardMeta: {
    color: COLORS.muted,
    marginTop: 2,
    fontSize: 12
  },
  historyCardPill: {
    borderRadius: 999,
    backgroundColor: COLORS.accentWash,
    color: COLORS.accentDark,
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 4,
    overflow: "hidden"
  },
  historyCardSummary: {
    color: COLORS.ink,
    lineHeight: 18,
    marginTop: 6
  },
  historyCardSummaryMuted: {
    color: COLORS.muted,
    lineHeight: 18,
    marginTop: 6,
    fontStyle: "italic"
  },
  historyCardMatch: {
    color: COLORS.accentDark,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 6
  },
  historyEmptyCard: {
    marginTop: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.line,
    backgroundColor: "#fbfdfc",
    padding: 12
  },
  historyEmptyTitle: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: "700"
  },
  historyEmptyText: {
    color: COLORS.muted,
    lineHeight: 19,
    marginTop: 4
  },
  signOffCard: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#b7d7d2",
    backgroundColor: "rgba(15, 118, 110, 0.08)",
    padding: 12
  },
  signOffTitle: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  signOffTimestamp: {
    color: COLORS.muted,
    marginTop: 2
  },
  signOffNoteCard: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#fbfdfc",
    padding: 10
  },
  signOffNoteLabel: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 4
  },
  signOffNoteText: {
    color: COLORS.ink,
    lineHeight: 20
  },
  inputLabel: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
    marginTop: 10
  },
  input: {
    minHeight: 42,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    color: COLORS.ink,
    backgroundColor: "#fbfdfc",
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8
  },
  compactTextArea: {
    minHeight: 68
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 6
  },
  choiceChip: {
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 999,
    backgroundColor: "#f8fbf9",
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginRight: 8,
    marginBottom: 8
  },
  choiceChipSelected: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentWash
  },
  choiceChipText: {
    color: COLORS.muted,
    fontWeight: "600"
  },
  choiceChipTextSelected: {
    color: COLORS.accentDark
  },
  lineItemRow: {
    marginBottom: 8
  },
  lineItemNumberRow: {
    flexDirection: "row",
    alignItems: "flex-start"
  },
  lineItemActionRow: {
    marginTop: 6,
    flexDirection: "row",
    alignItems: "flex-start",
    flexWrap: "wrap"
  },
  numberInput: {
    flex: 1,
    marginRight: 8
  },
  removeButton: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#ffffff",
    paddingHorizontal: 10,
    paddingVertical: 10
  },
  removeButtonText: {
    color: COLORS.warnText,
    fontWeight: "700"
  },
  lookupButton: {
    borderRadius: 8,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginRight: 10
  },
  lookupButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  lookupHintText: {
    color: COLORS.muted,
    flex: 1,
    minWidth: 160,
    fontSize: 11,
    lineHeight: 16
  },
  addButton: {
    marginTop: 8,
    borderRadius: 8,
    backgroundColor: COLORS.accentWash,
    paddingVertical: 9,
    alignItems: "center"
  },
  addButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  totalText: {
    color: COLORS.accentDark,
    fontWeight: "700",
    marginTop: 4
  },
  textArea: {
    minHeight: 108,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    color: COLORS.ink,
    backgroundColor: "#fbfdfc",
    paddingHorizontal: 10,
    paddingVertical: 9,
    textAlignVertical: "top"
  },
  shortTextArea: {
    minHeight: 80
  },
  captureButton: {
    borderRadius: 8,
    marginTop: 12,
    paddingVertical: 10,
    alignItems: "center"
  },
  captureStartButton: {
    backgroundColor: COLORS.accent
  },
  captureStopButton: {
    backgroundColor: "#a9442b"
  },
  captureButtonText: {
    color: "#ffffff",
    fontWeight: "700"
  },
  photoRow: {
    flexDirection: "row",
    marginTop: 10
  },
  photoButton: {
    flex: 1,
    marginRight: 8,
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    paddingVertical: 9,
    alignItems: "center"
  },
  photoButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  photoPreviewWrap: {
    marginTop: 12,
    alignItems: "flex-start"
  },
  photoPreview: {
    width: 140,
    height: 140,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#fbfdfc"
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 10,
    marginTop: 14,
    paddingVertical: 12,
    alignItems: "center"
  },
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 10,
    marginTop: 14,
    paddingVertical: 11,
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "800",
    fontSize: 14
  },
  primaryButtonText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 14
  },
  pendingNote: {
    color: COLORS.warnText,
    marginTop: 10
  },
  buttonDisabled: {
    opacity: 0.5
  },
  buttonPressed: {
    opacity: 0.85
  }
});
