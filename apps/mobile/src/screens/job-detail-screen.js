import React, { useEffect, useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";

export function JobDetailScreen({
  job,
  approving,
  errorText,
  onBack,
  onRefresh,
  onApprove,
  onOpenConfig
}) {
  const [customerMessage, setCustomerMessage] = useState(job.customerMessage || "");

  useEffect(() => {
    setCustomerMessage(job.customerMessage || "");
  }, [job.customerMessage, job.id]);

  const total = useMemo(
    () => (Array.isArray(job.lineItems)
      ? job.lineItems.reduce((sum, item) => sum + Number(item?.total || 0), 0)
      : 0),
    [job.lineItems]
  );

  const canApprove = job.status === "ready_for_review";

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

      <Section title="Capture Integration Placeholders">
        <Text style={styles.todoText}>TODO(Phase 4 Slice 2): Wire microphone capture to backend transcription flow.</Text>
        <Pressable disabled style={styles.placeholderButton}>
          <Text style={styles.placeholderButtonText}>Record Voice Note (Placeholder)</Text>
        </Pressable>

        <Text style={styles.todoText}>TODO(Phase 4 Slice 2): Wire camera/photo picker for job photos.</Text>
        <Pressable disabled style={styles.placeholderButton}>
          <Text style={styles.placeholderButtonText}>Capture or Attach Photo (Placeholder)</Text>
        </Pressable>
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
  todoText: {
    color: "#facc15",
    marginBottom: 8,
    lineHeight: 18
  },
  placeholderButton: {
    backgroundColor: "#1e293b",
    borderColor: "#334155",
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 12,
    paddingVertical: 10,
    alignItems: "center",
    opacity: 0.6
  },
  placeholderButtonText: {
    color: "#cbd5e1",
    fontWeight: "600"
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
  warningText: {
    color: "#fbbf24",
    marginTop: 10
  },
  buttonDisabled: {
    opacity: 0.5
  },
  buttonPressed: {
    opacity: 0.85
  }
});
