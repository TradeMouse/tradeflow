import React from "react";
import {
  Pressable,
  SafeAreaView,
  ScrollView,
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
  brandMark: "#e8c067",
  accent: "#0f766e",
  accentDark: "#0b504b",
  accentWash: "#dbece8"
});

const ONBOARDING_STEPS = Object.freeze([
  {
    key: "capture",
    index: "01",
    title: "Create the work order",
    body: "Start with one quick draft, then capture the customer details from the job site."
  },
  {
    key: "voice",
    index: "02",
    title: "Record the voice note",
    body: "Speak the scope, parts, price changes, schedule, and follow-up while the job is fresh."
  },
  {
    key: "review",
    index: "03",
    title: "Review the estimate",
    body: "Check customer info, line items, message text, and dispatch details before sending."
  },
  {
    key: "send",
    index: "04",
    title: "Send and track sign-off",
    body: "Send the estimate, watch delivery status, and confirm when the customer approves. If setup fails later, open Settings to re-enter your access code or reconnect to the managed backend."
  }
]);

export function ProductOnboardingScreen({
  saving,
  onSkip,
  onStartFirstJob
}) {
  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.heroPanel}>
          <View style={styles.brandRow}>
            <View style={styles.brandMark}>
              <Text style={styles.brandMarkText}>TF</Text>
            </View>
            <View>
              <Text style={styles.brandTitle}>tradeflow</Text>
              <Text style={styles.brandCopy}>Voice-first work orders</Text>
            </View>
          </View>
          <Text style={styles.eyebrow}>First run</Text>
          <Text style={styles.title}>Run the first job from field notes to sign-off.</Text>
          <Text style={styles.subtitle}>
            The fastest path is one draft, one voice note, one reviewed estimate.
          </Text>
        </View>

        <View style={styles.stepsPanel}>
          {ONBOARDING_STEPS.map((step) => (
            <View key={step.key} style={styles.stepRow}>
              <View style={styles.stepIndex}>
                <Text style={styles.stepIndexText}>{step.index}</Text>
              </View>
              <View style={styles.stepCopy}>
                <Text style={styles.stepTitle}>{step.title}</Text>
                <Text style={styles.stepBody}>{step.body}</Text>
              </View>
            </View>
          ))}
        </View>

        <View style={styles.actionPanel}>
          <Pressable
            disabled={saving}
            onPress={onStartFirstJob}
            style={({ pressed }) => [
              styles.primaryButton,
              saving && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.primaryButtonText}>
              {saving ? "Starting..." : "Start First Job"}
            </Text>
          </Pressable>

          <Pressable
            disabled={saving}
            onPress={onSkip}
            style={({ pressed }) => [
              styles.secondaryButton,
              saving && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.secondaryButtonText}>Skip for Now</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.wash
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 28
  },
  heroPanel: {
    backgroundColor: COLORS.sidebar,
    borderRadius: 8,
    padding: 14
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 14
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: COLORS.brandMark,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 10
  },
  brandMarkText: {
    color: COLORS.sidebar,
    fontSize: 16,
    fontWeight: "800"
  },
  brandTitle: {
    color: COLORS.sidebarText,
    fontSize: 18,
    fontWeight: "700"
  },
  brandCopy: {
    color: "#b8c5bf",
    marginTop: 1
  },
  eyebrow: {
    color: "#8ad8d2",
    fontSize: 12,
    fontWeight: "800",
    marginBottom: 8,
    textTransform: "uppercase"
  },
  title: {
    color: COLORS.sidebarText,
    fontSize: 24,
    fontWeight: "800",
    lineHeight: 30
  },
  subtitle: {
    color: "#dbece8",
    lineHeight: 20,
    marginTop: 10
  },
  stepsPanel: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  stepRow: {
    flexDirection: "row",
    paddingVertical: 10,
    borderBottomColor: COLORS.line,
    borderBottomWidth: 1
  },
  stepIndex: {
    width: 42,
    height: 42,
    borderRadius: 8,
    backgroundColor: COLORS.accentWash,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12
  },
  stepIndexText: {
    color: COLORS.accentDark,
    fontSize: 12,
    fontWeight: "800"
  },
  stepCopy: {
    flex: 1
  },
  stepTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: "800"
  },
  stepBody: {
    color: COLORS.muted,
    lineHeight: 19,
    marginTop: 4
  },
  actionPanel: {
    marginTop: 14
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center"
  },
  primaryButtonText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "800"
  },
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    marginTop: 10,
    paddingVertical: 11,
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "800"
  },
  buttonDisabled: {
    opacity: 0.55
  },
  buttonPressed: {
    opacity: 0.86
  }
});
