import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  ActivityIndicator,
  Linking,
  Image,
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
import { inferAudioMimeType } from "../utils/audio-mime.js";
import {
  buildEditableJobUpdate,
  canSendEstimate,
  createEditableJobForm,
  hasSuccessfulDelivery,
  isJobSendRetryable,
  isPlaceholderCustomerName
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

export function JobDetailScreen({
  jobs,
  job,
  approving,
  errorText,
  queueStatus,
  retryingOfflineQueue,
  mediaBaseUrl,
  mediaHeaders,
  onBack,
  onRefresh,
  onApprove,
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
  workflowState,
  onClearCaptureReview
}) {
  const [editForm, setEditForm] = useState(() => createEditableJobForm(job));
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [captureErrorText, setCaptureErrorText] = useState("");
  const [clearingJobConflicts, setClearingJobConflicts] = useState(false);
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recordingStartedAtRef = useRef(0);

  useEffect(() => {
    setEditForm(createEditableJobForm(job));
  }, [job]);

  useEffect(() => () => {
    audioRecorder.stop().catch(() => {});
  }, [audioRecorder]);

  const editableJob = useMemo(
    () => buildEditableJobUpdate(job, editForm),
    [editForm, job]
  );

  const total = useMemo(
    () => (Array.isArray(editableJob.lineItems)
      ? editableJob.lineItems.reduce((sum, item) => sum + Number(item?.total || 0), 0)
      : 0),
    [editableJob.lineItems]
  );

  const latestPhoto = useMemo(() => {
    const photos = Array.isArray(job.photos) ? job.photos : [];
    return photos.length > 0 ? photos[photos.length - 1] : null;
  }, [job.photos]);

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

  const retryableSend = isJobSendRetryable(editableJob);
  const canSend = canSendEstimate(editableJob);
  const captureDisabled = approving || processingCapture || recordingBusy || captureBusy || savingJob;
  const deliveryMetadata = useMemo(
    () => buildDeliveryMetadataView(job.delivery, job.customerSignOff),
    [job.customerSignOff, job.delivery]
  );
  const customerHistoryEntries = useMemo(
    () => buildCustomerHistoryEntries(jobs, editableJob),
    [editableJob, jobs]
  );
  const scheduleSummary = useMemo(
    () => describeJobSchedule(editableJob),
    [editableJob]
  );
  const hasDeliveryMetadata = Boolean(job.delivery && typeof job.delivery === "object");
  const pendingQueueCount = Math.max(0, Number(queueStatus?.pendingCount || 0));
  const conflictQueueCount = Math.max(0, Number(queueStatus?.conflictCount || 0));
  const hasQueuedOperations = pendingQueueCount > 0 || conflictQueueCount > 0;
  const conflictErrorText = sanitizeString(queueStatus?.latestConflictError, "");
  const queueRetryHint = sanitizeString(queueStatus?.retryHint, "");
  const activeWorkflowState = useMemo(() => {
    if (workflowState) {
      return workflowState;
    }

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
  }, [approving, captureStatusText, processingCapture, savingJob, workflowState]);

  function updateFormField(field, value) {
    setEditForm((current) => ({
      ...current,
      [field]: value
    }));
  }

  function updateLineItem(index, field, value) {
    setEditForm((current) => ({
      ...current,
      lineItems: current.lineItems.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item
      )
    }));
  }

  function addLineItem() {
    setEditForm((current) => ({
      ...current,
      lineItems: [
        ...current.lineItems,
        {
          description: "",
          quantity: "1",
          unitPrice: "0"
        }
      ]
    }));
  }

  function removeLineItem(index) {
    setEditForm((current) => ({
      ...current,
      lineItems: current.lineItems.filter((_, itemIndex) => itemIndex !== index)
    }));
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

    await onSaveJob(editableJob);
  }

  async function handleClearConflicts() {
    if (!onClearJobConflicts || !job?.id) {
      return;
    }

    setClearingJobConflicts(true);
    try {
      const removedCount = await onClearJobConflicts(job.id);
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
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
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
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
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
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.heroPanel}>
        <View style={styles.heroTopRow}>
        <View>
          <Text style={styles.eyebrow}>Work Order</Text>
          <Text style={styles.title}>
            {editForm.customerName || (isPlaceholderCustomerName(job.customer?.name) ? "New customer" : "Customer")}
          </Text>
          <Text style={styles.heroMeta}>{editableJob.tradeType || "General service"}</Text>
          <Text style={styles.heroScheduleMeta}>{scheduleSummary.label}</Text>
        </View>
          <View style={styles.stagePill}>
            <Text style={styles.stagePillText}>{toReadableStatus(job.status, job.delivery)}</Text>
          </View>
        </View>

        <View style={styles.actionRow}>
          <Pressable onPress={onBack} style={({ pressed }) => [styles.heroActionButton, pressed && styles.buttonPressed]}>
            <Text style={styles.heroActionText}>Back</Text>
          </Pressable>
          <Pressable onPress={onRefresh} style={({ pressed }) => [styles.heroActionButton, pressed && styles.buttonPressed]}>
            <Text style={styles.heroActionText}>Refresh</Text>
          </Pressable>
          <Pressable onPress={onOpenConfig} style={({ pressed }) => [styles.heroActionButton, pressed && styles.buttonPressed]}>
            <Text style={styles.heroActionText}>Settings</Text>
          </Pressable>
        </View>

        <Text style={styles.rateMeta}>Labor rate ${Number(editableJob.laborRate || 0).toFixed(2)}/hr</Text>
      </View>

      {activeWorkflowState ? (
        <View style={styles.workflowBanner}>
          <ActivityIndicator color={COLORS.accent} size="small" />
          <View style={styles.workflowBannerContent}>
            <Text style={styles.workflowBannerTitle}>{activeWorkflowState.title}</Text>
            <Text style={styles.workflowBannerText}>{activeWorkflowState.body}</Text>
            {Array.isArray(activeWorkflowState.steps) && activeWorkflowState.steps.length > 0 ? (
              <View style={styles.workflowBannerSteps}>
                {activeWorkflowState.steps.map((step) => (
                  <Text key={step} style={styles.workflowBannerStepText}>- {step}</Text>
                ))}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {errorText ? (
        <View style={styles.warningBanner}>
          <Text style={styles.warningText}>{errorText}</Text>
        </View>
      ) : null}
      {captureErrorText ? (
        <View style={styles.warningBanner}>
          <Text style={styles.warningText}>{captureErrorText}</Text>
        </View>
      ) : null}
      {!activeWorkflowState && captureStatusText ? (
        <View style={styles.progressBanner}>
          <ActivityIndicator color={COLORS.accent} size="small" />
          <Text style={styles.progressText}>{captureStatusText}</Text>
        </View>
      ) : null}
      {captureResultText ? (
        <View style={styles.successBanner}>
          <Text style={styles.successText}>{captureResultText}</Text>
        </View>
      ) : null}
      {captureReviewState ? (
        <View style={styles.reviewBanner}>
          <View style={styles.reviewBannerHeader}>
            <View style={styles.reviewBannerHeaderText}>
              <Text style={styles.reviewBannerTitle}>{captureReviewState.title || "Review this voice update"}</Text>
              <Text style={styles.reviewBannerText}>
                {captureReviewState.body || "Tradeflow flagged this voice note for review before sending."}
              </Text>
            </View>
            <View style={styles.reviewPill}>
              <Text style={styles.reviewPillText}>Low confidence</Text>
            </View>
          </View>

          {Array.isArray(captureReviewState.changes) && captureReviewState.changes.length > 0 ? (
            <View style={styles.reviewChangeList}>
              {captureReviewState.changes.map((change) => (
                <Text key={change.key || change.label} style={styles.reviewChangeText}>
                  • {change.label}
                </Text>
              ))}
            </View>
          ) : null}

          {typeof onClearCaptureReview === "function" ? (
            <Pressable
              onPress={onClearCaptureReview}
              style={({ pressed }) => [styles.reviewDismissButton, pressed && styles.buttonPressed]}
            >
              <Text style={styles.reviewDismissText}>Reviewed</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {hasQueuedOperations ? (
        <View style={styles.queueBanner}>
          <View style={styles.queueBannerContent}>
            <Text style={styles.queueBannerTitle}>Job sync queue</Text>
            <Text style={styles.queueBannerText}>
              Pending {pendingQueueCount} | Conflict {conflictQueueCount}
            </Text>
            {conflictQueueCount > 0 ? (
              <>
                <Text style={styles.queueConflictTitle}>This job needs conflict resolution.</Text>
                {conflictErrorText ? (
                  <Text style={styles.queueConflictText}>Last error: {conflictErrorText}</Text>
                ) : null}
                <Text style={styles.queueHintText}>
                  {queueRetryHint || "Refresh this job, then tap Retry Queue."}
                </Text>
              </>
            ) : (
              <Text style={styles.queueHintText}>
                {queueRetryHint || "Pending updates retry automatically when connectivity stabilizes."}
              </Text>
            )}
          </View>
          <View style={styles.queueBannerActions}>
            {conflictQueueCount > 0 ? (
              <Pressable
                disabled={retryingOfflineQueue || clearingJobConflicts}
                onPress={handleClearConflicts}
                style={({ pressed }) => [
                  styles.queueClearButton,
                  (retryingOfflineQueue || clearingJobConflicts) && styles.buttonDisabled,
                  pressed && styles.buttonPressed
                ]}
              >
                <Text style={styles.queueClearText}>
                  {clearingJobConflicts ? "Clearing..." : "Clear Conflicts"}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              disabled={retryingOfflineQueue || clearingJobConflicts}
              onPress={() => onRetryOfflineQueue?.(job.id)}
              style={({ pressed }) => [
                styles.queueRetryButton,
                (retryingOfflineQueue || clearingJobConflicts) && styles.buttonDisabled,
                pressed && styles.buttonPressed
              ]}
            >
              <Text style={styles.queueRetryText}>
                {retryingOfflineQueue ? "Retrying..." : "Retry Queue"}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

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

      <Section title="Schedule & Dispatch">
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

        <Text style={styles.bodyTextMuted}>
          Voice tip: say "schedule for 2026-06-30" or "assign to Mike" to update this section.
        </Text>
      </Section>

      <Section title="Customer & Job History">
        <Text style={styles.bodyTextMuted}>
          Recent jobs tied to this customer. Tradeflow matches on name, phone, email, or address.
        </Text>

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

      <Section title="Job Summary">
        <TextInput
          multiline
          onChangeText={(value) => updateFormField("summary", value)}
          placeholder="Job summary"
          placeholderTextColor="#8a9892"
          style={styles.textArea}
          textAlignVertical="top"
          value={editForm.summary}
        />

        <Text style={styles.inputLabel}>Follow-up Note</Text>
        <TextInput
          multiline
          onChangeText={(value) => updateFormField("recommendedFollowUp", value)}
          placeholder="Follow-up recommendation"
          placeholderTextColor="#8a9892"
          style={[styles.textArea, styles.shortTextArea]}
          textAlignVertical="top"
          value={editForm.recommendedFollowUp}
        />
      </Section>

      <Section title="Estimate Items">
        {editForm.lineItems.length === 0 ? (
          <Text style={styles.bodyText}>No estimate items yet.</Text>
        ) : (
          <View>
            {editForm.lineItems.map((item, index) => (
              <View key={`${item.description || "line"}-${index}`} style={styles.lineItemRow}>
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

      <Section title="Customer Message">
        <TextInput
          multiline
          onChangeText={(value) => updateFormField("customerMessage", value)}
          placeholder="Message shown to the customer"
          placeholderTextColor="#8a9892"
          style={styles.textArea}
          value={editForm.customerMessage}
        />
      </Section>

      {deliveryMetadata ? (
        <Section title="Delivery">
          {hasDeliveryMetadata ? (
            <>
              <Text style={styles.bodyText}>Status {toReadableDeliveryStatus(deliveryMetadata.status)}</Text>
              <Text style={styles.bodyTextMuted}>Method {toReadableChannel(deliveryMetadata.channel)}</Text>
              <Text style={styles.bodyTextMuted}>To {deliveryMetadata.recipient}</Text>
              <Text style={styles.bodyTextMuted}>Attempts {deliveryMetadata.attemptCount}</Text>
              {deliveryMetadata.lastAttemptAt ? (
                <Text style={styles.bodyTextMuted}>Last attempt {deliveryMetadata.lastAttemptAt}</Text>
              ) : null}
            </>
          ) : null}

          {deliveryMetadata.customerSignOff ? (
            <View style={styles.signOffCard}>
              <Text style={styles.signOffTitle}>
                Customer sign-off {deliveryMetadata.customerSignOff.statusLabel}
              </Text>
              {[
                ["Requested", deliveryMetadata.customerSignOff.createdAt],
                ["Viewed", deliveryMetadata.customerSignOff.viewedAt],
                ["Signed off", deliveryMetadata.customerSignOff.signedOffAt],
                ["Expires", deliveryMetadata.customerSignOff.expiresAt],
                ["Expired", deliveryMetadata.customerSignOff.expiredAt],
                ["Updated", deliveryMetadata.customerSignOff.updatedAt]
              ]
                .filter(([, value]) => value)
                .map(([label, value]) => (
                  <Text key={`${label}-${value}`} style={styles.signOffTimestamp}>
                    {label} {value}
                  </Text>
                ))}
              {deliveryMetadata.customerSignOff.note ? (
                <View style={styles.signOffNoteCard}>
                  <Text style={styles.signOffNoteLabel}>Customer note</Text>
                  <Text style={styles.signOffNoteText}>{deliveryMetadata.customerSignOff.note}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </Section>
      ) : null}

      <Section title="Voice & Photo Capture">
        <Text style={styles.bodyTextMuted}>
          Record a voice note and attach a photo before sending the estimate.
        </Text>

        <Pressable
          disabled={captureDisabled}
          onPress={handleToggleRecording}
          style={({ pressed }) => [
            styles.captureButton,
            isRecording ? styles.captureStopButton : styles.captureStartButton,
            captureDisabled && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
        <Text style={styles.captureButtonText}>
          {processingCapture || savingJob || approving
            ? "Applying changes..."
            : recordingBusy
              ? "Working..."
              : isRecording
                ? "Stop Recording & Process"
                : "Start Voice Recording"}
        </Text>
        </Pressable>

        <View style={styles.photoRow}>
          <Pressable
            disabled={captureDisabled}
            onPress={handleCapturePhoto}
            style={({ pressed }) => [
              styles.photoButton,
              captureDisabled && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.photoButtonText}>{captureBusy ? "Working..." : "Capture Photo"}</Text>
          </Pressable>

          <Pressable
            disabled={captureDisabled}
            onPress={handlePickPhoto}
            style={({ pressed }) => [
              styles.photoButton,
              captureDisabled && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.photoButtonText}>{captureBusy ? "Working..." : "Pick Photo"}</Text>
          </Pressable>
        </View>

        {photoSource ? (
          <View style={styles.photoPreviewWrap}>
            <Image source={photoSource} style={styles.photoPreview} />
            <Text style={styles.bodyTextMuted}>{latestPhoto.name || "Latest photo"}</Text>
          </View>
        ) : null}
      </Section>

      <Pressable
        disabled={savingJob || approving || processingCapture}
        onPress={handleSaveChanges}
        style={({ pressed }) => [
          styles.secondaryButton,
          (savingJob || approving || processingCapture) && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.secondaryButtonText}>{savingJob ? "Saving..." : "Save Changes"}</Text>
      </Pressable>

      <Pressable
        disabled={approving || !canSend}
        onPress={() => onApprove(editableJob, editForm.customerMessage)}
        style={({ pressed }) => [
          styles.primaryButton,
          (!canSend || approving) && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.primaryButtonText}>
          {approving ? "Sending..." : retryableSend ? "Retry Send" : canSend ? "Send Estimate" : "Complete Details Before Sending"}
        </Text>
      </Pressable>

      {retryableSend ? (
        <Text style={styles.pendingNote}>
          Send did not complete. Fix customer contact details if needed, then retry.
        </Text>
      ) : null}

      {!canSend ? (
        <Text style={styles.pendingNote}>
          {hasSuccessfulDelivery(editableJob) ? "This estimate has already been sent." : "Finish voice note processing before sending this estimate."}
        </Text>
      ) : null}
    </ScrollView>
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

function formatHistoryDate(value) {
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

function toReadableStatus(status, delivery) {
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
      return hasSuccessfulDelivery({ delivery }) ? "Sent" : "Send Pending";
    default:
      return "In Progress";
  }
}

function toReadableDeliveryStatus(status) {
  switch (status) {
    case "sent":
      return "Sent";
    case "failed":
      return "Not Sent";
    default:
      return "In Progress";
  }
}

function toReadableChannel(channel) {
  switch (channel) {
    case "sms":
      return "Text Message";
    case "email":
      return "Email";
    default:
      return "Direct Message";
  }
}

function addDays(date, days) {
  const base = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(base.getTime())) {
    return new Date();
  }

  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

function isSafePhotoPreviewUrl(photoUrl, mediaBaseUrl) {
  if (!photoUrl) {
    return false;
  }

  if (isTrustedMediaUrl(photoUrl, mediaBaseUrl)) {
    return true;
  }

  const localUrlPattern = /^(file|content|ph|assets-library):/i;
  return localUrlPattern.test(photoUrl);
}

function isTrustedMediaUrl(photoUrl, mediaBaseUrl) {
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
    paddingHorizontal: 16,
    paddingTop: 52,
    paddingBottom: 28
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
    borderRadius: 10,
    marginTop: 12,
    padding: 14
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 10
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
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#f8fbfa",
    padding: 12,
    marginTop: 10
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
    lineHeight: 19,
    marginTop: 8
  },
  historyCardSummaryMuted: {
    color: COLORS.muted,
    lineHeight: 19,
    marginTop: 8,
    fontStyle: "italic"
  },
  historyCardMatch: {
    color: COLORS.accentDark,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 8
  },
  historyEmptyCard: {
    marginTop: 10,
    borderRadius: 10,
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
    borderRadius: 10,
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
    minHeight: 44,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    color: COLORS.ink,
    backgroundColor: "#fbfdfc",
    paddingHorizontal: 10,
    paddingVertical: 9,
    marginBottom: 8
  },
  compactTextArea: {
    minHeight: 72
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
    paddingHorizontal: 11,
    paddingVertical: 7,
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
    marginBottom: 9
  },
  lineItemNumberRow: {
    flexDirection: "row",
    alignItems: "flex-start"
  },
  lineItemActionRow: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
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
    paddingVertical: 11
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
    minWidth: 180,
    fontSize: 12,
    lineHeight: 16
  },
  addButton: {
    marginTop: 8,
    borderRadius: 8,
    backgroundColor: COLORS.accentWash,
    paddingVertical: 10,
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
    minHeight: 120,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    color: COLORS.ink,
    backgroundColor: "#fbfdfc",
    paddingHorizontal: 10,
    paddingVertical: 10,
    textAlignVertical: "top"
  },
  shortTextArea: {
    minHeight: 88
  },
  captureButton: {
    borderRadius: 8,
    marginTop: 12,
    paddingVertical: 11,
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
    paddingVertical: 10,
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
    paddingVertical: 13,
    alignItems: "center"
  },
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 10,
    marginTop: 14,
    paddingVertical: 12,
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "800",
    fontSize: 15
  },
  primaryButtonText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 15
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
