import React from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { sanitizeString } from "../utils/sanitize.js";

import { Banner } from "../ui/banner.js";
import { RecordPulse } from "../ui/record-pulse.js";
import { COLORS, RADIUS, SPACING, TYPE } from "../ui/theme.js";

export function JobDetailHeroPanel({
  customerTitle,
  tradeTypeLabel,
  scheduleLabel,
  statusLabel,
  laborRateLabel,
  onBack,
  onRefresh,
  onOpenConfig
}) {
  return (
    <View style={styles.heroPanel}>
      <View style={styles.heroTopRow}>
        <View style={styles.heroCopy}>
          <Text style={styles.title}>{customerTitle}</Text>
          <Text style={styles.heroMeta}>
            {[tradeTypeLabel, scheduleLabel].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <View style={styles.stagePill}>
          <Text style={styles.stagePillText}>{statusLabel}</Text>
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

      {laborRateLabel ? <Text style={styles.rateMeta}>{laborRateLabel}</Text> : null}
    </View>
  );
}

export function JobDetailStatusStack({
  activeWorkflowState,
  errorText,
  captureErrorText,
  captureStatusText,
  captureResultText,
  captureReviewState,
  onClearCaptureReview,
  hasQueuedOperations,
  pendingQueueCount,
  conflictQueueCount,
  conflictErrorText,
  queueRetryHint,
  retryingOfflineQueue,
  clearingJobConflicts,
  onClearConflicts,
  onRetryOfflineQueue,
  jobId
}) {
  // Prefer one primary interrupt banner so the field screen does not stack
  // workflow + capture + review chrome at once. Queue remains secondary.
  const showWorkflow = Boolean(activeWorkflowState);
  const showError = Boolean(errorText);
  const showCaptureError = Boolean(captureErrorText) && !showWorkflow;
  const showReview = Boolean(captureReviewState) && !showWorkflow;
  const showCaptureStatus = Boolean(captureStatusText) && !showWorkflow && !showReview && !showCaptureError;
  const showCaptureResult = Boolean(captureResultText) && !showWorkflow && !showReview && !showCaptureError && !showCaptureStatus;

  const hasContent = Boolean(
    showWorkflow
      || showError
      || showCaptureError
      || showCaptureStatus
      || showCaptureResult
      || showReview
      || hasQueuedOperations
  );

  if (!hasContent) {
    return null;
  }

  return (
    <>
      {showWorkflow ? (
        <View style={styles.workflowBanner}>
          <ActivityIndicator color={COLORS.accent} size="small" />
          <View style={styles.workflowBannerContent}>
            <Text style={styles.workflowBannerTitle}>{activeWorkflowState.title}</Text>
            <Text style={styles.workflowBannerText}>{activeWorkflowState.body}</Text>
            {Array.isArray(activeWorkflowState.steps) && activeWorkflowState.steps.length > 0 ? (
              <View style={styles.workflowBannerSteps}>
                {activeWorkflowState.steps.map((step) => (
                  <Text key={step} style={styles.workflowBannerStepText}>
                    - {step}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {showError ? (
        <Banner tone="warning">{errorText}</Banner>
      ) : null}

      {showCaptureError ? (
        <Banner tone="warning">{captureErrorText}</Banner>
      ) : null}

      {showCaptureStatus ? (
        <View style={styles.progressBanner}>
          <ActivityIndicator color={COLORS.accent} size="small" />
          <Text style={styles.progressText}>{captureStatusText}</Text>
        </View>
      ) : null}

      {showCaptureResult ? (
        <Banner tone="success">{captureResultText}</Banner>
      ) : null}

      {showReview ? (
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
                  {"\u2022"} {change.label}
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
                onPress={onClearConflicts}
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
              onPress={() => onRetryOfflineQueue?.(jobId)}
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
    </>
  );
}

export function JobDetailDeliverySection({ deliveryMetadata, hasDeliveryMetadata }) {
  const metadata = deliveryMetadata || {};
  const deliveryTargets = Array.isArray(metadata.targets) ? metadata.targets.filter(Boolean) : [];
  const signOffEntries = [
    ["Requested", metadata.customerSignOff?.createdAt],
    ["Viewed", metadata.customerSignOff?.viewedAt],
    ["Signed off", metadata.customerSignOff?.signedOffAt],
    ["Expires", metadata.customerSignOff?.expiresAt],
    ["Expired", metadata.customerSignOff?.expiredAt],
    ["Updated", metadata.customerSignOff?.updatedAt]
  ].filter(([, value]) => value);
  return (
    <DetailSection title="Delivery">
      {hasDeliveryMetadata ? (
        <>
          <Text style={styles.bodyText}>Status {toReadableDeliveryStatus(metadata.status)}</Text>
          <Text style={styles.bodyTextMuted}>Method {toReadableChannel(metadata.channel)}</Text>
          <Text style={styles.bodyTextMuted}>To {metadata.recipient}</Text>
          <Text style={styles.bodyTextMuted}>Attempts {metadata.attemptCount}</Text>
          {deliveryTargets.length > 1 ? (
            <View style={styles.deliveryTargetList}>
              <Text style={styles.bodyTextMuted}>Delivered to all contacts</Text>
              {deliveryTargets.map((target, index) => (
                <Text key={`${target.channel}-${target.recipient}-${index}`} style={styles.deliveryTargetText}>
                  {toReadableChannel(target.channel)} {target.recipient}
                </Text>
              ))}
            </View>
          ) : null}
          {metadata.lastAttemptAt ? (
            <Text style={styles.bodyTextMuted}>Last attempt {metadata.lastAttemptAt}</Text>
          ) : null}
        </>
      ) : null}

      {!hasDeliveryMetadata ? (
        <View style={styles.deliveryEmptyCard}>
          <Text style={styles.deliveryEmptyTitle}>No delivery record yet</Text>
          <Text style={styles.deliveryEmptyText}>
            Send the consent link or estimate to create the delivery history here.
          </Text>
        </View>
      ) : null}

      {metadata.customerSignOff ? (
        <View style={styles.signOffCard}>
          <Text style={styles.signOffTitle}>
            Customer sign-off {metadata.customerSignOff.statusLabel}
          </Text>
          {signOffEntries.map(([label, value]) => (
            <Text key={`${label}-${value}`} style={styles.signOffTimestamp}>
              {label} {value}
            </Text>
          ))}
          {metadata.customerSignOff.note ? (
            <View style={styles.signOffNoteCard}>
              <Text style={styles.signOffNoteLabel}>Customer note</Text>
              <Text style={styles.signOffNoteText}>{metadata.customerSignOff.note}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </DetailSection>
  );
}

export function JobDetailConsentSection({ deliveryMetadata }) {
  const metadata = deliveryMetadata || {};
  const smsConsentEntries = [
    ["Requested", metadata.smsConsent?.requestedAt],
    ["Approved", metadata.smsConsent?.approvedAt],
    ["Expires", metadata.smsConsent?.expiresAt],
    ["Updated", metadata.smsConsent?.updatedAt]
  ].filter(([, value]) => value);
  const needsConsent = sanitizeString(metadata.smsConsent?.status, "") !== "approved";

  return (
    <DetailSection title="Consent">
      <View style={[styles.consentBanner, needsConsent ? styles.consentBannerWarn : styles.consentBannerGood]}>
        <Text style={styles.consentBannerTitle}>
          {needsConsent ? "Consent needed" : "Consent approved"}
        </Text>
        <Text style={styles.consentBannerText}>
          {needsConsent
            ? "Send the public opt-in link first. The estimate follows after approval."
            : "This number is approved for job-related texts."}
        </Text>
      </View>

      {metadata.smsConsent ? (
        <View style={styles.smsConsentCard}>
          <Text style={styles.signOffTitle}>Text consent {metadata.smsConsent.statusLabel}</Text>
          {smsConsentEntries.map(([label, value]) => (
            <Text key={`${label}-${value}`} style={styles.signOffTimestamp}>
              {label} {value}
            </Text>
          ))}
          {metadata.smsConsent.requestedPhone ? (
            <Text style={styles.signOffTimestamp}>Phone {metadata.smsConsent.requestedPhone}</Text>
          ) : null}
          {metadata.smsConsent.note ? (
            <View style={styles.signOffNoteCard}>
              <Text style={styles.signOffNoteLabel}>Consent note</Text>
              <Text style={styles.signOffNoteText}>{metadata.smsConsent.note}</Text>
            </View>
          ) : null}
        </View>
      ) : (
        <View style={styles.consentEmptyCard}>
          <Text style={styles.consentEmptyTitle}>No consent record yet</Text>
          <Text style={styles.consentEmptyText}>
            The first SMS for this number should link to the public consent page.
          </Text>
        </View>
      )}

      <View style={styles.consentFlowCard}>
        <Text style={styles.consentFlowTitle}>Consent flow</Text>
        <Text style={styles.consentFlowText}>1. Send the consent link for first-time numbers.</Text>
        <Text style={styles.consentFlowText}>2. Queue the estimate after the customer approves.</Text>
        <Text style={styles.consentFlowText}>3. Track delivery and sign-off on the next screen.</Text>
      </View>
    </DetailSection>
  );
}

export function JobDetailCaptureSection({
  captureDisabled,
  isRecording,
  recordingBusy,
  captureBusy,
  processingCapture,
  savingJob,
  approving,
  onToggleRecording,
  onCapturePhoto,
  onPickPhoto,
  photoSource,
  latestPhotoName
}) {
  const captureButtonLabel = processingCapture || savingJob || approving
    ? "Applying changes..."
    : recordingBusy
      ? "Working..."
      : isRecording
        ? "Stop Recording & Process"
        : "Start Voice Recording";

  return (
    <DetailSection title="Record">
      <Text style={styles.captureIntroText}>
        Record the job update. Photos are optional — add them below when helpful.
      </Text>

      <RecordPulse active={Boolean(isRecording) && !captureDisabled}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={captureButtonLabel}
          accessibilityState={{ busy: Boolean(recordingBusy || processingCapture), selected: Boolean(isRecording) }}
          disabled={captureDisabled}
          onPress={onToggleRecording}
          style={({ pressed }) => [
            styles.captureButton,
            isRecording ? styles.captureStopButton : styles.captureStartButton,
            captureDisabled && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.captureButtonText}>{captureButtonLabel}</Text>
          {isRecording ? (
            <Text style={styles.captureRecordingHint}>Recording — tap to stop</Text>
          ) : null}
        </Pressable>
      </RecordPulse>

      <Text style={styles.photoSectionLabel}>Photos</Text>
      <View style={styles.photoRow}>
        <Pressable
          disabled={captureDisabled}
          onPress={onCapturePhoto}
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
          onPress={onPickPhoto}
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
          <Text style={styles.bodyTextMuted}>{latestPhotoName}</Text>
        </View>
      ) : null}
    </DetailSection>
  );
}

export function JobDetailActionPanel({
  savingJob,
  approving,
  processingCapture,
  canSend,
  retryableSend,
  pendingConsentDelivery,
  hasSuccessfulDelivery,
  revisionCandidate,
  hasRevisionChanges,
  needsSmsConsent,
  onSavePress,
  onApprovePress
}) {
  const saveLabel = savingJob
    ? "Saving..."
    : revisionCandidate && hasRevisionChanges
      ? "Save Revised Estimate"
      : "Save Changes";
  const sendLabel = approving
    ? "Sending..."
    : pendingConsentDelivery
      ? "Queue Estimate"
    : retryableSend
      ? "Retry Send"
      : revisionCandidate
        ? "Send Revised Estimate"
        : needsSmsConsent
          ? "Send Consent Link"
        : canSend
          ? "Send Estimate"
          : "Complete Details Before Sending";

  const sendStatusChip = pendingConsentDelivery
    ? "Waiting on consent"
    : hasSuccessfulDelivery
      ? "Delivered"
      : retryableSend
        ? "Send failed — retry"
        : needsSmsConsent
          ? "Consent required"
          : canSend
            ? "Ready to send"
            : "Finish details first";

  const helperNote = pendingConsentDelivery
    ? "Consent link sent. After the customer opts in, tap Queue Estimate."
    : retryableSend
      ? "Send did not complete. Fix contact details if needed, then retry."
      : needsSmsConsent
        ? "Send the consent link first. The estimate queues after approval."
        : !canSend
          ? (hasSuccessfulDelivery
            ? "Edit and save this estimate before sending a new revision."
            : "Finish voice note processing before sending this estimate.")
          : null;

  return (
    <>
      <View style={styles.sendStatusChip} accessibilityRole="text">
        <Text style={styles.sendStatusChipText}>{sendStatusChip}</Text>
      </View>

      <View style={styles.actionFooterRow}>
        <Pressable
          disabled={savingJob || approving || processingCapture}
          onPress={onSavePress}
          style={({ pressed }) => [
            styles.secondaryButton,
            styles.actionFooterButton,
            (savingJob || approving || processingCapture) && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.secondaryButtonText}>{saveLabel}</Text>
        </Pressable>

        <Pressable
          disabled={approving || !canSend}
          onPress={onApprovePress}
          style={({ pressed }) => [
            styles.primaryButton,
            styles.actionFooterButton,
            (!canSend || approving) && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.primaryButtonText}>{sendLabel}</Text>
        </Pressable>
      </View>

      {helperNote ? (
        <Text style={styles.pendingNote}>{helperNote}</Text>
      ) : null}
    </>
  );
}


export function JobDetailDepositPanel({
  canRequestDeposit,
  depositAmount,
  depositStatus,
  depositCheckoutUrl,
  depositLoading,
  onDepositAmountChange,
  onRequestDepositPress,
  onOpenCheckoutPress
}) {
  if (!canRequestDeposit) {
    return null;
  }

  const statusLabel = toReadableDepositStatus(depositStatus);
  const requestLabel = depositLoading ? "Requesting..." : "Request Deposit";

  return (
    <DetailSection title="Deposit">
      <Text style={styles.bodyTextMuted}>
        Collect a deposit through hosted checkout after the estimate is approved. Card details stay with the payment provider.
      </Text>

      <Text style={styles.inputLabel}>Deposit Amount (USD)</Text>
      <TextInput
        keyboardType="decimal-pad"
        onChangeText={onDepositAmountChange}
        placeholder="0.00"
        placeholderTextColor="#8a9892"
        style={styles.input}
        value={depositAmount}
      />

      <Text style={styles.metaLine}>Status: {statusLabel}</Text>

      <Pressable
        disabled={depositLoading}
        onPress={onRequestDepositPress}
        style={({ pressed }) => [
          styles.primaryButton,
          depositLoading && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.primaryButtonText}>{requestLabel}</Text>
      </Pressable>

      {depositCheckoutUrl ? (
        <Pressable
          onPress={onOpenCheckoutPress}
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}
        >
          <Text style={styles.secondaryButtonText}>Open Checkout Link</Text>
        </Pressable>
      ) : null}
    </DetailSection>
  );
}

function toReadableDepositStatus(status) {
  switch (status) {
    case "pending":
      return "Pending";
    case "paid":
      return "Paid";
    case "failed":
      return "Failed";
    case "canceled":
      return "Canceled";
    default:
      return "Not requested";
  }
}

function DetailSection({ title, children }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function toReadableDeliveryStatus(status) {
  switch (status) {
    case "sent":
      return "Sent";
    case "failed":
      return "Not Sent";
    case "partial":
      return "Partially Sent";
    case "pending_consent":
      return "Consent Requested";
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
    case "multi":
      return "Multi-channel";
    default:
      return "Direct Message";
  }
}

const styles = StyleSheet.create({
  section: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    marginTop: 12,
    padding: 12
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 8
  },
  heroPanel: {
    backgroundColor: COLORS.sidebar,
    borderRadius: RADIUS.default,
    padding: SPACING.md
  },
  heroTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start"
  },
  heroCopy: {
    flex: 1,
    minWidth: 0,
    paddingRight: SPACING.xs
  },
  title: {
    color: COLORS.sidebarText,
    fontSize: TYPE.title,
    fontWeight: "700",
    lineHeight: 26
  },
  heroMeta: {
    color: COLORS.brandCopyOnDark,
    marginTop: 4,
    fontSize: TYPE.caption,
    lineHeight: 18
  },
  stagePill: {
    borderRadius: RADIUS.tight,
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    paddingHorizontal: SPACING.xs,
    paddingVertical: 4,
    marginLeft: SPACING.xs
  },
  stagePillText: {
    color: COLORS.sidebarText,
    fontWeight: "700",
    fontSize: TYPE.label
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: SPACING.sm
  },
  heroActionButton: {
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    borderRadius: RADIUS.default,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    marginRight: SPACING.xs,
    marginBottom: SPACING.xs
  },
  heroActionText: {
    color: COLORS.sidebarText,
    fontWeight: "700",
    fontSize: TYPE.caption
  },
  rateMeta: {
    color: COLORS.brandCopyOnDark,
    marginTop: SPACING.xs,
    fontSize: TYPE.label
  },
  workflowBanner: {
    marginTop: SPACING.sm,
    flexDirection: "row",
    alignItems: "flex-start",
    borderRadius: RADIUS.default,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm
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
    backgroundColor: "rgba(31, 92, 139, 0.11)",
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
    backgroundColor: "rgba(31, 92, 139, 0.11)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "column"
  },
  queueBannerContent: {
    flex: 1,
    marginRight: 0
  },
  queueBannerActions: {
    minWidth: 120,
    alignItems: "stretch",
    marginTop: 8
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
  bodyText: {
    color: COLORS.ink,
    lineHeight: 20
  },
  bodyTextMuted: {
    color: COLORS.muted,
    marginTop: 2
  },
  inputLabel: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "700",
    marginTop: 12,
    marginBottom: 6
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 10,
    backgroundColor: "#fbfdfc",
    color: COLORS.ink,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16
  },
  metaLine: {
    color: COLORS.muted,
    marginTop: 10,
    marginBottom: 12
  },
  captureIntroText: {
    color: COLORS.muted,
    lineHeight: 20,
    marginBottom: SPACING.sm,
    fontSize: TYPE.body
  },
  captureButton: {
    borderRadius: RADIUS.default,
    marginTop: SPACING.xs,
    minHeight: 64,
    paddingVertical: SPACING.md,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center"
  },
  captureStartButton: {
    backgroundColor: COLORS.accent
  },
  captureStopButton: {
    backgroundColor: COLORS.danger
  },
  captureButtonText: {
    color: COLORS.sidebarText,
    fontWeight: "700",
    fontSize: TYPE.heading,
    letterSpacing: 0.2
  },
  captureRecordingHint: {
    color: "rgba(255, 255, 255, 0.85)",
    marginTop: 4,
    fontSize: TYPE.caption,
    fontWeight: "600"
  },
  photoSectionLabel: {
    color: COLORS.muted,
    fontSize: TYPE.caption,
    fontWeight: "700",
    marginTop: SPACING.md,
    marginBottom: SPACING.xxs,
    textTransform: "uppercase",
    letterSpacing: 0.4
  },
  deliveryEmptyCard: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.line,
    backgroundColor: "#fbfdfc",
    padding: 12
  },
  deliveryEmptyTitle: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: "700"
  },
  deliveryEmptyText: {
    color: COLORS.muted,
    lineHeight: 19,
    marginTop: 4
  },
  signOffCard: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#b7c9da",
    backgroundColor: "rgba(31, 92, 139, 0.08)",
    padding: 12
  },
  signOffTitle: {
    color: COLORS.accentDark,
    fontWeight: "700",
    fontSize: 14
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
  smsConsentCard: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#c9ddc4",
    backgroundColor: "rgba(227, 239, 223, 0.6)",
    padding: 12
  },
  consentBanner: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  consentBannerWarn: {
    borderColor: "#d59b5f",
    backgroundColor: COLORS.warnBg
  },
  consentBannerGood: {
    borderColor: "#8bb8b1",
    backgroundColor: COLORS.goodBg
  },
  consentBannerTitle: {
    color: COLORS.accentDark,
    fontWeight: "800",
    fontSize: 14
  },
  consentBannerText: {
    color: COLORS.accentDark,
    lineHeight: 18,
    marginTop: 4
  },
  consentEmptyCard: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.line,
    backgroundColor: "#fbfdfc",
    padding: 12
  },
  consentEmptyTitle: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: "700"
  },
  consentEmptyText: {
    color: COLORS.muted,
    lineHeight: 19,
    marginTop: 4
  },
  consentFlowCard: {
    marginTop: 10,
    borderRadius: RADIUS.default,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.wash,
    padding: 12
  },
  consentFlowTitle: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: "700"
  },
  consentFlowText: {
    color: COLORS.muted,
    lineHeight: 18,
    marginTop: 4
  },
  deliveryTargetList: {
    marginTop: 8,
    marginBottom: 2,
    paddingLeft: 2
  },
  deliveryTargetText: {
    color: COLORS.ink,
    marginTop: 4,
    fontWeight: "600"
  },
  photoRow: {
    flexDirection: "row",
    marginTop: SPACING.xs
  },
  photoButton: {
    flex: 1,
    marginRight: SPACING.xs,
    backgroundColor: COLORS.accentWash,
    borderRadius: RADIUS.default,
    paddingVertical: SPACING.sm,
    alignItems: "center"
  },
  photoButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  photoPreviewWrap: {
    marginTop: SPACING.sm,
    alignItems: "flex-start"
  },
  photoPreview: {
    width: 140,
    height: 140,
    borderRadius: RADIUS.default,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.wash
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
    borderRadius: RADIUS.default,
    marginTop: SPACING.md,
    paddingVertical: SPACING.sm,
    alignItems: "center"
  },
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: RADIUS.default,
    marginTop: SPACING.md,
    paddingVertical: SPACING.sm,
    alignItems: "center"
  },
  sendStatusChip: {
    alignSelf: "flex-start",
    marginTop: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  sendStatusChipText: {
    color: COLORS.accentDark,
    fontSize: 12,
    fontWeight: "700"
  },
  actionFooterRow: {
    flexDirection: "row",
    alignItems: "stretch",
    marginTop: 14
  },
  actionFooterButton: {
    flex: 1,
    marginTop: 0
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "800",
    fontSize: 14,
    textAlign: "center"
  },
  primaryButtonText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 14,
    textAlign: "center"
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
