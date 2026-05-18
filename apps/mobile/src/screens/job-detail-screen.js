import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { Audio } from "expo-av";
import * as ImagePicker from "expo-image-picker";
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
  job,
  approving,
  errorText,
  mediaHeaders,
  onBack,
  onRefresh,
  onApprove,
  onOpenConfig,
  onProcessVoiceCapture,
  onAddPhoto,
  processingCapture,
  captureStatusText,
  captureResultText
}) {
  const [customerMessage, setCustomerMessage] = useState(job.customerMessage || "");
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [captureErrorText, setCaptureErrorText] = useState("");
  const recordingRef = useRef(null);

  useEffect(() => {
    setCustomerMessage(job.customerMessage || "");
  }, [job.customerMessage, job.id]);

  useEffect(() => () => {
    const recording = recordingRef.current;
    if (recording) {
      recording.stopAndUnloadAsync().catch(() => {});
    }
  }, []);

  const total = useMemo(
    () => (Array.isArray(job.lineItems)
      ? job.lineItems.reduce((sum, item) => sum + Number(item?.total || 0), 0)
      : 0),
    [job.lineItems]
  );

  const latestPhoto = useMemo(() => {
    const photos = Array.isArray(job.photos) ? job.photos : [];
    return photos.length > 0 ? photos[photos.length - 1] : null;
  }, [job.photos]);

  const photoSource = useMemo(() => {
    if (!latestPhoto?.url) {
      return null;
    }

    const headers =
      mediaHeaders && typeof mediaHeaders === "object" ? { ...mediaHeaders } : undefined;
    return headers
      ? { uri: latestPhoto.url, headers }
      : { uri: latestPhoto.url };
  }, [latestPhoto?.url, mediaHeaders]);

  const canApprove = job.status === "ready_for_review";
  const captureDisabled = approving || processingCapture || recordingBusy || captureBusy;
  const deliveryMetadata = useMemo(() => buildDeliveryMetadataView(job.delivery), [job.delivery]);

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
      const permission = await Audio.requestPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Microphone permission is required to record voice notes.");
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true
      });

      const created = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );

      recordingRef.current = created.recording;
      setIsRecording(true);
    } catch {
      setCaptureErrorText("Could not start audio recording. Check microphone permission and retry.");
      setIsRecording(false);
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => {});
    } finally {
      setRecordingBusy(false);
    }
  }

  async function stopRecordingAndProcess() {
    setCaptureErrorText("");
    setRecordingBusy(true);

    try {
      const recording = recordingRef.current;
      if (!recording) {
        throw new Error("Recording session was not initialized.");
      }

      await recording.stopAndUnloadAsync();
      const status = await recording.getStatusAsync();
      const uri = recording.getURI();

      recordingRef.current = null;
      setIsRecording(false);
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => {});

      if (!uri) {
        throw new Error("Voice recording file could not be resolved.");
      }

      await onProcessVoiceCapture({
        uri,
        mimeType: inferAudioMimeType(uri),
        durationMillis: Number(status?.durationMillis || 0)
      });
    } catch {
      recordingRef.current = null;
      setIsRecording(false);
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => {});
      setCaptureErrorText("Could not process voice recording. Try recording again.");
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
            <Text style={styles.title}>{job.customer?.name || "Customer"}</Text>
            <Text style={styles.heroMeta}>{job.tradeType || "General service"}</Text>
          </View>
          <View style={styles.stagePill}>
            <Text style={styles.stagePillText}>{toReadableStatus(job.status)}</Text>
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

        <Text style={styles.rateMeta}>Labor rate ${Number(job.laborRate || 0).toFixed(2)}/hr</Text>
      </View>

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
      {captureStatusText ? (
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

      <Section title="Job Summary">
        <Text style={styles.bodyText}>{job.summary || "No summary yet."}</Text>
      </Section>

      <Section title="Estimate Items">
        {(job.lineItems || []).length === 0 ? (
          <Text style={styles.bodyText}>No estimate items yet.</Text>
        ) : (
          <View>
            {job.lineItems.map((item, index) => (
              <View key={`${item.description || "line"}-${index}`} style={styles.lineItemRow}>
                <Text style={styles.bodyText}>{item.description}</Text>
                <Text style={styles.bodyTextMuted}>
                  {item.quantity} x ${Number(item.unitPrice || 0).toFixed(2)} = ${Number(item.total || 0).toFixed(2)}
                </Text>
              </View>
            ))}
            <Text style={styles.totalText}>Estimated total ${total.toFixed(2)}</Text>
          </View>
        )}
      </Section>

      <Section title="Customer Message">
        <TextInput
          multiline
          onChangeText={setCustomerMessage}
          placeholder="Message shown to the customer"
          placeholderTextColor="#8a9892"
          style={styles.textArea}
          value={customerMessage}
        />
      </Section>

      {deliveryMetadata ? (
        <Section title="Delivery">
          <Text style={styles.bodyText}>Status {toReadableDeliveryStatus(deliveryMetadata.status)}</Text>
          <Text style={styles.bodyTextMuted}>Method {toReadableChannel(deliveryMetadata.channel)}</Text>
          <Text style={styles.bodyTextMuted}>To {deliveryMetadata.recipient}</Text>
          <Text style={styles.bodyTextMuted}>Attempts {deliveryMetadata.attemptCount}</Text>
          {deliveryMetadata.lastAttemptAt ? (
            <Text style={styles.bodyTextMuted}>Last attempt {deliveryMetadata.lastAttemptAt}</Text>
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
            {recordingBusy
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
        disabled={approving || !canApprove}
        onPress={() => onApprove(job, customerMessage)}
        style={({ pressed }) => [
          styles.primaryButton,
          (!canApprove || approving) && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.primaryButtonText}>
          {approving ? "Sending..." : canApprove ? "Send Estimate" : "Complete Details Before Sending"}
        </Text>
      </Pressable>

      {!canApprove ? (
        <Text style={styles.pendingNote}>
          Finish voice note processing before sending this estimate.
        </Text>
      ) : null}
    </ScrollView>
  );
}

function inferAudioMimeType(uri) {
  const normalized = String(uri || "").toLowerCase();
  if (normalized.endsWith(".caf")) {
    return "audio/x-caf";
  }
  if (normalized.endsWith(".wav")) {
    return "audio/wav";
  }
  if (normalized.endsWith(".aac")) {
    return "audio/aac";
  }
  if (normalized.endsWith(".mp3")) {
    return "audio/mpeg";
  }
  return "audio/mp4";
}

function Section({ title, children }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function toReadableStatus(status) {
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
      return "Sent";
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
  lineItemRow: {
    marginBottom: 9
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
