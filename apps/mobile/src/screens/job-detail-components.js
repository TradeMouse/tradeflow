import React from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View
} from "react-native";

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
        <View>
          <Text style={styles.eyebrow}>Work Order</Text>
          <Text style={styles.title}>{customerTitle}</Text>
          <Text style={styles.heroMeta}>{tradeTypeLabel}</Text>
          <Text style={styles.heroScheduleMeta}>{scheduleLabel}</Text>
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

      <Text style={styles.rateMeta}>{laborRateLabel}</Text>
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
  const hasContent = Boolean(
    activeWorkflowState
      || errorText
      || captureErrorText
      || captureStatusText
      || captureResultText
      || captureReviewState
      || hasQueuedOperations
  );

  if (!hasContent) {
    return null;
  }

  return (
    <>
      {activeWorkflowState ? (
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
  if (!deliveryMetadata) {
    return null;
  }

  const deliveryTargets = Array.isArray(deliveryMetadata.targets) ? deliveryMetadata.targets.filter(Boolean) : [];
  const signOffEntries = [
    ["Requested", deliveryMetadata.customerSignOff?.createdAt],
    ["Viewed", deliveryMetadata.customerSignOff?.viewedAt],
    ["Signed off", deliveryMetadata.customerSignOff?.signedOffAt],
    ["Expires", deliveryMetadata.customerSignOff?.expiresAt],
    ["Expired", deliveryMetadata.customerSignOff?.expiredAt],
    ["Updated", deliveryMetadata.customerSignOff?.updatedAt]
  ].filter(([, value]) => value);
  const smsConsentEntries = [
    ["Requested", deliveryMetadata.smsConsent?.requestedAt],
    ["Approved", deliveryMetadata.smsConsent?.approvedAt],
    ["Expires", deliveryMetadata.smsConsent?.expiresAt],
    ["Updated", deliveryMetadata.smsConsent?.updatedAt]
  ].filter(([, value]) => value);

  return (
    <DetailSection title="Delivery">
      {hasDeliveryMetadata ? (
        <>
          <Text style={styles.bodyText}>Status {toReadableDeliveryStatus(deliveryMetadata.status)}</Text>
          <Text style={styles.bodyTextMuted}>Method {toReadableChannel(deliveryMetadata.channel)}</Text>
          <Text style={styles.bodyTextMuted}>To {deliveryMetadata.recipient}</Text>
          <Text style={styles.bodyTextMuted}>Attempts {deliveryMetadata.attemptCount}</Text>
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
          {signOffEntries.map(([label, value]) => (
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

      {deliveryMetadata.smsConsent ? (
        <View style={styles.smsConsentCard}>
          <Text style={styles.signOffTitle}>
            Text consent {deliveryMetadata.smsConsent.statusLabel}
          </Text>
          {smsConsentEntries.map(([label, value]) => (
            <Text key={`${label}-${value}`} style={styles.signOffTimestamp}>
              {label} {value}
            </Text>
          ))}
          {deliveryMetadata.smsConsent.requestedPhone ? (
            <Text style={styles.signOffTimestamp}>
              Phone {deliveryMetadata.smsConsent.requestedPhone}
            </Text>
          ) : null}
          {deliveryMetadata.smsConsent.note ? (
            <View style={styles.signOffNoteCard}>
              <Text style={styles.signOffNoteLabel}>Consent note</Text>
              <Text style={styles.signOffNoteText}>{deliveryMetadata.smsConsent.note}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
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
    <DetailSection title="Voice & Photo Capture">
      <Text style={styles.captureIntroText}>
        Record a voice note and attach a photo before sending the estimate.
      </Text>

      <Pressable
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
      </Pressable>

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
  hasSuccessfulDelivery,
  revisionCandidate,
  hasRevisionChanges,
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
    : retryableSend
      ? "Retry Send"
      : revisionCandidate
        ? "Send Revised Estimate"
        : canSend
          ? "Send Estimate"
          : "Complete Details Before Sending";

  return (
    <>
      <Pressable
        disabled={savingJob || approving || processingCapture}
        onPress={onSavePress}
        style={({ pressed }) => [
          styles.secondaryButton,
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
          (!canSend || approving) && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.primaryButtonText}>{sendLabel}</Text>
      </Pressable>

      {retryableSend ? (
        <Text style={styles.pendingNote}>
          Send did not complete. Fix customer contact details if needed, then retry.
        </Text>
      ) : null}

      {!canSend ? (
        <Text style={styles.pendingNote}>
          {hasSuccessfulDelivery ? "Edit and save this estimate before sending a new revision." : "Finish voice note processing before sending this estimate."}
        </Text>
      ) : null}
    </>
  );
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
  bodyText: {
    color: COLORS.ink,
    lineHeight: 20
  },
  bodyTextMuted: {
    color: COLORS.muted,
    marginTop: 2
  },
  captureIntroText: {
    color: COLORS.ink,
    lineHeight: 20,
    marginBottom: 10,
    fontWeight: "600"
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
  smsConsentCard: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#c9ddc4",
    backgroundColor: "rgba(227, 239, 223, 0.6)",
    padding: 12
  },
  captureButton: {
    borderRadius: 8,
    marginTop: 14,
    minHeight: 58,
    paddingVertical: 14,
    alignSelf: "stretch",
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
    fontWeight: "700",
    fontSize: 16,
    letterSpacing: 0.2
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
