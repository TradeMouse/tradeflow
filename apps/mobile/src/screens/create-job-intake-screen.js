import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import {
  DEFAULT_TRADE_TYPE,
  DEFAULT_URGENCY,
  TRADE_TYPE_OPTIONS,
  URGENCY_OPTIONS,
  getTradeTemplate
} from "../jobs/create-job-draft";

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
  warningText: "#7a3d06",
  warningBg: "rgba(200, 117, 42, 0.16)"
});

export function CreateJobIntakeScreen({
  creatingJob,
  errorText,
  onBack,
  onCreateFromIntake,
  onQuickDraft
}) {
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [tradeType, setTradeType] = useState(DEFAULT_TRADE_TYPE);
  const [urgency, setUrgency] = useState(DEFAULT_URGENCY);
  const [scopeNotes, setScopeNotes] = useState("");
  const [validationError, setValidationError] = useState("");

  const selectedTemplate = useMemo(() => getTradeTemplate(tradeType), [tradeType]);

  async function handleCreateGuidedDraft() {
    const trimmedName = customerName.trim();
    if (!trimmedName) {
      setValidationError("Customer name is required.");
      return;
    }

    setValidationError("");
    await onCreateFromIntake({
      customerName: trimmedName,
      customerPhone,
      customerAddress,
      tradeType,
      urgency,
      scopeNotes
    });
  }

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.heroCard}>
          <Text style={styles.eyebrow}>Create Job</Text>
          <Text style={styles.title}>Guided Intake</Text>
          <Text style={styles.subtitle}>Capture customer details before opening the draft.</Text>
        </View>

        <Section step="1" title="Customer">
          <TextInput
            autoCapitalize="words"
            editable={!creatingJob}
            onChangeText={setCustomerName}
            placeholder="Customer name"
            placeholderTextColor="#8a9892"
            style={styles.input}
            value={customerName}
          />
          <TextInput
            editable={!creatingJob}
            keyboardType="phone-pad"
            onChangeText={setCustomerPhone}
            placeholder="Phone number"
            placeholderTextColor="#8a9892"
            style={styles.input}
            value={customerPhone}
          />
        </Section>

        <Section step="2" title="Location">
          <TextInput
            editable={!creatingJob}
            multiline
            onChangeText={setCustomerAddress}
            placeholder="Street address or site location"
            placeholderTextColor="#8a9892"
            style={[styles.input, styles.textArea]}
            textAlignVertical="top"
            value={customerAddress}
          />
        </Section>

        <Section step="3" title="Trade">
          <View style={styles.choiceRow}>
            {TRADE_TYPE_OPTIONS.map((option) => (
              <ChoiceChip
                disabled={creatingJob}
                key={option.value}
                label={option.label}
                onPress={() => setTradeType(option.value)}
                selected={tradeType === option.value}
              />
            ))}
          </View>
          <View style={styles.templateCard}>
            <Text style={styles.templateTitle}>
              Default labor rate ${Number(selectedTemplate.laborRate).toFixed(2)}/hr
            </Text>
            {selectedTemplate.starterLineItems.map((item, index) => (
              <Text key={`${item.description}-${index}`} style={styles.templateLine}>
                - {item.description} ({item.quantity} x ${Number(item.unitPrice).toFixed(2)})
              </Text>
            ))}
          </View>
        </Section>

        <Section step="4" title="Urgency">
          <View style={styles.choiceRow}>
            {URGENCY_OPTIONS.map((option) => (
              <ChoiceChip
                disabled={creatingJob}
                key={option.value}
                label={option.label}
                onPress={() => setUrgency(option.value)}
                selected={urgency === option.value}
              />
            ))}
          </View>
        </Section>

        <Section step="5" title="Scope Notes">
          <TextInput
            editable={!creatingJob}
            multiline
            onChangeText={setScopeNotes}
            placeholder="Describe issue, constraints, and requested work."
            placeholderTextColor="#8a9892"
            style={[styles.input, styles.scopeArea]}
            textAlignVertical="top"
            value={scopeNotes}
          />
        </Section>

        {validationError ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{validationError}</Text>
          </View>
        ) : null}

        {errorText ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{errorText}</Text>
          </View>
        ) : null}

        <Pressable
          disabled={creatingJob}
          onPress={handleCreateGuidedDraft}
          style={({ pressed }) => [
            styles.primaryButton,
            creatingJob && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          {creatingJob ? (
            <ActivityIndicator color="#ffffff" size="small" />
          ) : (
            <Text style={styles.primaryButtonText}>Create Guided Draft</Text>
          )}
        </Pressable>

        <Pressable
          disabled={creatingJob}
          onPress={onQuickDraft}
          style={({ pressed }) => [
            styles.secondaryButton,
            creatingJob && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.secondaryButtonText}>Quick Draft Instead</Text>
        </Pressable>

        <Pressable
          disabled={creatingJob}
          onPress={onBack}
          style={({ pressed }) => [styles.tertiaryButton, pressed && styles.buttonPressed]}
        >
          <Text style={styles.tertiaryButtonText}>Back to Jobs</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function Section({ step, title, children }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>
        Step {step}: {title}
      </Text>
      {children}
    </View>
  );
}

function ChoiceChip({ label, onPress, selected, disabled }) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        selected && styles.chipSelected,
        disabled && styles.buttonDisabled,
        pressed && styles.buttonPressed
      ]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.wash
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 52,
    paddingBottom: 30
  },
  heroCard: {
    backgroundColor: COLORS.sidebar,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 15
  },
  eyebrow: {
    color: "#8ad8d2",
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase"
  },
  title: {
    marginTop: 4,
    color: COLORS.sidebarText,
    fontSize: 24,
    fontWeight: "700"
  },
  subtitle: {
    marginTop: 4,
    color: "#b8c5bf"
  },
  section: {
    marginTop: 12,
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 12
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 10
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 8,
    backgroundColor: "#fbfdfc",
    color: COLORS.ink,
    paddingHorizontal: 10,
    paddingVertical: 10,
    marginBottom: 8
  },
  textArea: {
    minHeight: 72
  },
  scopeArea: {
    minHeight: 100
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 4
  },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 999,
    backgroundColor: "#f8fbf9",
    paddingHorizontal: 11,
    paddingVertical: 7,
    marginRight: 8,
    marginBottom: 8
  },
  chipSelected: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentWash
  },
  chipText: {
    color: COLORS.muted,
    fontWeight: "600"
  },
  chipTextSelected: {
    color: COLORS.accentDark
  },
  templateCard: {
    marginTop: 2,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 8,
    backgroundColor: "#fbfdfc",
    paddingHorizontal: 10,
    paddingVertical: 9
  },
  templateTitle: {
    color: COLORS.ink,
    fontWeight: "700",
    marginBottom: 4
  },
  templateLine: {
    color: COLORS.muted
  },
  errorBanner: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d59b5f",
    backgroundColor: COLORS.warningBg,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  errorText: {
    color: COLORS.warningText
  },
  primaryButton: {
    marginTop: 14,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    minHeight: 46,
    justifyContent: "center",
    alignItems: "center"
  },
  primaryButtonText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 15
  },
  secondaryButton: {
    marginTop: 10,
    borderRadius: 10,
    backgroundColor: COLORS.accentWash,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  tertiaryButton: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.line,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#ffffff"
  },
  tertiaryButtonText: {
    color: COLORS.muted,
    fontWeight: "700"
  },
  buttonDisabled: {
    opacity: 0.5
  },
  buttonPressed: {
    opacity: 0.85
  }
});
