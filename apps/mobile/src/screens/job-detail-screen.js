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
      <View style={styles.topRow}>
        <Pressable onPress={onBack} style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}>
          <Text style={styles.secondaryButtonText}>Back</Text>
        </Pressable>
        <View style={styles.topActions}>
          <Pressable
            onPress={onRefresh}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}
          >
            <Text style={styles.secondaryButtonText}>Refresh</Text>
          </Pressable>
          <View style={styles.spacer8} />
          <Pressable
            onPress={onOpenConfig}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}
          >
            <Text style={styles.secondaryButtonText}>Config</Text>
          </Pressable>
        </View>
      </View>

      <Text style={styles.title}>{job.customer?.name || "Customer"}</Text>
      <Text style={styles.meta}>{job.tradeType || "Trade"}</Text>
      <Text style={styles.meta}>Status: {job.status}</Text>
      <Text style={styles.meta}>Labor rate: ${Number(job.laborRate || 0).toFixed(2)}</Text>

      {errorText ? <Text style={styles.errorText}>{errorText}</Text> : null}
      {captureErrorText ? <Text style={styles.errorText}>{captureErrorText}</Text> : null}
      {captureStatusText ? (
        <View style={styles.processingBanner}>
          <ActivityIndicator color="#93c5fd" size="small" />
          <Text style={styles.processingText}>{captureStatusText}</Text>
        </View>
      ) : null}
      {captureResultText ? <Text style={styles.successText}>{captureResultText}</Text> : null}

      <Section title="Summary">
        <Text style={styles.bodyText}>{job.summary || "No summary yet."}</Text>
      </Section>

      <Section title="Line Items">
        {(job.lineItems || []).length === 0 ? (
          <Text style={styles.bodyText}>No extracted line items yet.</Text>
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
            <Text style={styles.totalText}>Estimated total: ${total.toFixed(2)}</Text>
          </View>
        )}
      </Section>

      <Section title="Customer Message">
        <TextInput
          multiline
          onChangeText={setCustomerMessage}
          placeholder="Customer-facing message to send"
          placeholderTextColor="#7c8ca3"
          style={styles.textArea}
          value={customerMessage}
        />
      </Section>

      {deliveryMetadata ? (
        <Section title="Delivery">
          <Text style={styles.bodyText}>Status: {deliveryMetadata.status}</Text>
          <Text style={styles.bodyTextMuted}>Channel: {deliveryMetadata.channel}</Text>
          <Text style={styles.bodyTextMuted}>Recipient: {deliveryMetadata.recipient}</Text>
          <Text style={styles.bodyTextMuted}>Attempts: {deliveryMetadata.attemptCount}</Text>
          {deliveryMetadata.lastAttemptAt ? (
            <Text style={styles.bodyTextMuted}>Last attempt: {deliveryMetadata.lastAttemptAt}</Text>
          ) : null}
          {deliveryMetadata.provider ? (
            <Text style={styles.bodyTextMuted}>Provider: {deliveryMetadata.provider}</Text>
          ) : null}
          {deliveryMetadata.idempotencyKey ? (
            <Text style={styles.bodyTextMuted}>Idempotency key: {deliveryMetadata.idempotencyKey}</Text>
          ) : null}
        </Section>
      ) : null}

      <Section title="Voice + Photo Capture">
        <Text style={styles.bodyTextMuted}>
          Record a voice note and attach photos. Processing runs through backend transcription and extraction.
        </Text>

        <Pressable
          disabled={captureDisabled}
          onPress={handleToggleRecording}
          style={({ pressed }) => [
            styles.captureButton,
            isRecording ? styles.captureButtonDanger : styles.captureButtonPrimary,
            captureDisabled && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.captureButtonText}>
            {recordingBusy
              ? "Working..."
              : isRecording
                ? "Stop Recording + Process"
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
          {approving ? "Approving..." : canApprove ? "Approve + Send" : "Requires ready_for_review status"}
        </Text>
      </Pressable>

      {!canApprove ? (
        <Text style={styles.warningText}>
          Backend status transitions are enforced. Move this job to `ready_for_review` before approving.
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

const styles = StyleSheet.create({
  screen: {
    backgroundColor: "#0b1020",
    paddingHorizontal: 16,
    paddingTop: 56,
    paddingBottom: 32
  },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16
  },
  topActions: {
    flexDirection: "row"
  },
  spacer8: {
    width: 8
  },
  title: {
    color: "#f8fafc",
    fontSize: 28,
    fontWeight: "700"
  },
  meta: {
    color: "#cbd5e1",
    marginTop: 2
  },
  section: {
    backgroundColor: "#111827",
    borderColor: "#26344a",
    borderWidth: 1,
    borderRadius: 12,
    marginTop: 14,
    padding: 14
  },
  sectionTitle: {
    color: "#f8fafc",
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 10
  },
  bodyText: {
    color: "#e2e8f0",
    lineHeight: 20
  },
  bodyTextMuted: {
    color: "#93a4bc",
    marginTop: 2
  },
  lineItemRow: {
    marginBottom: 10
  },
  totalText: {
    color: "#bbf7d0",
    fontWeight: "700",
    marginTop: 4
  },
  textArea: {
    minHeight: 120,
    borderColor: "#334155",
    borderWidth: 1,
    borderRadius: 10,
    color: "#f8fafc",
    backgroundColor: "#0f172a",
    paddingHorizontal: 10,
    paddingVertical: 10,
    textAlignVertical: "top"
  },
  primaryButton: {
    backgroundColor: "#22c55e",
    borderRadius: 12,
    marginTop: 18,
    paddingVertical: 13,
    alignItems: "center"
  },
  primaryButtonText: {
    color: "#052e16",
    fontWeight: "800",
    fontSize: 16
  },
  captureButton: {
    borderRadius: 10,
    marginTop: 12,
    paddingVertical: 11,
    alignItems: "center"
  },
  captureButtonPrimary: {
    backgroundColor: "#0ea5e9"
  },
  captureButtonDanger: {
    backgroundColor: "#ef4444"
  },
  captureButtonText: {
    color: "#f8fafc",
    fontWeight: "700"
  },
  photoRow: {
    flexDirection: "row",
    marginTop: 10
  },
  photoButton: {
    flex: 1,
    marginRight: 8,
    backgroundColor: "#1d4ed8",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center"
  },
  photoButtonText: {
    color: "#f8fafc",
    fontWeight: "700"
  },
  photoPreviewWrap: {
    marginTop: 12,
    alignItems: "flex-start"
  },
  photoPreview: {
    width: 140,
    height: 140,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#334155",
    backgroundColor: "#0f172a"
  },
  secondaryButton: {
    backgroundColor: "#1e293b",
    borderColor: "#334155",
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  secondaryButtonText: {
    color: "#e2e8f0",
    fontWeight: "600"
  },
  errorText: {
    color: "#fecaca",
    marginTop: 10
  },
  successText: {
    color: "#bbf7d0",
    marginTop: 10
  },
  warningText: {
    color: "#fbbf24",
    marginTop: 10
  },
  processingBanner: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#10253d",
    borderColor: "#1d4f7a",
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  processingText: {
    color: "#bfdbfe",
    marginLeft: 8
  },
  buttonDisabled: {
    opacity: 0.5
  },
  buttonPressed: {
    opacity: 0.85
  }
});
