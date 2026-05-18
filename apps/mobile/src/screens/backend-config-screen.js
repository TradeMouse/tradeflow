import React, { useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { DEFAULT_BACKEND_CONFIG } from "../storage/backend-config-store";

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
  accentWash: "#dbece8",
  warnText: "#7a3d06",
  warnBg: "rgba(200, 117, 42, 0.16)"
});

export function BackendConfigScreen({ initialConfig, saving, onSave }) {
  const [baseUrl, setBaseUrl] = useState(initialConfig?.baseUrl || DEFAULT_BACKEND_CONFIG.baseUrl);
  const [authToken, setAuthToken] = useState(initialConfig?.authToken || DEFAULT_BACKEND_CONFIG.authToken);
  const [orgId, setOrgId] = useState(initialConfig?.orgId || DEFAULT_BACKEND_CONFIG.orgId);

  const validationError = useMemo(() => {
    if (!baseUrl.trim()) {
      return "Backend URL is required.";
    }
    if (!authToken.trim()) {
      return "Access token is required.";
    }
    if (!orgId.trim()) {
      return "Organization ID is required.";
    }
    return "";
  }, [authToken, baseUrl, orgId]);

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.select({ ios: "padding", android: undefined })}
    >
      <View style={styles.heroCard}>
        <View style={styles.brandRow}>
          <View style={styles.brandMark}>
            <Text style={styles.brandMarkText}>TF</Text>
          </View>
          <View>
            <Text style={styles.brandTitle}>tradeflow</Text>
            <Text style={styles.brandCopy}>Mobile setup</Text>
          </View>
        </View>
        <Text style={styles.eyebrow}>Connection</Text>
        <Text style={styles.title}>Backend Settings</Text>
        <Text style={styles.subtitle}>Set your backend details for mobile sync.</Text>
      </View>

      <View style={styles.formPanel}>
        <Text style={styles.label}>Backend URL</Text>
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setBaseUrl}
          placeholder="http://10.0.2.2:4180"
          placeholderTextColor="#8a9892"
          style={styles.input}
          value={baseUrl}
        />

        <Text style={styles.label}>Access Token</Text>
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setAuthToken}
          placeholder="dev-local-token"
          placeholderTextColor="#8a9892"
          style={styles.input}
          value={authToken}
        />

        <Text style={styles.label}>Organization ID</Text>
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setOrgId}
          placeholder="org-demo"
          placeholderTextColor="#8a9892"
          style={styles.input}
          value={orgId}
        />

        <Text style={styles.note}>
          On emulator use `10.0.2.2`. On device use your computer LAN IP.
        </Text>

        {validationError ? (
          <View style={styles.warningBanner}>
            <Text style={styles.warningText}>{validationError}</Text>
          </View>
        ) : null}

        <Pressable
          disabled={saving || Boolean(validationError)}
          onPress={() => onSave({ baseUrl, authToken, orgId })}
          style={({ pressed }) => [
            styles.primaryButton,
            (saving || Boolean(validationError)) && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.primaryButtonText}>{saving ? "Saving..." : "Save and Continue"}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.wash,
    padding: 16,
    justifyContent: "center"
  },
  heroCard: {
    backgroundColor: COLORS.sidebar,
    borderRadius: 14,
    padding: 16,
    marginBottom: 12
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10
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
    fontWeight: "800",
    fontSize: 16
  },
  brandTitle: {
    color: COLORS.sidebarText,
    fontSize: 18,
    fontWeight: "700"
  },
  brandCopy: {
    color: "#b8c5bf"
  },
  eyebrow: {
    color: "#8ad8d2",
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase"
  },
  title: {
    color: COLORS.sidebarText,
    fontSize: 24,
    fontWeight: "700",
    marginTop: 2
  },
  subtitle: {
    color: "#b8c5bf",
    marginTop: 2
  },
  formPanel: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 10,
    padding: 14
  },
  label: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
    marginTop: 8
  },
  input: {
    backgroundColor: "#fbfdfc",
    borderColor: COLORS.line,
    borderRadius: 8,
    borderWidth: 1,
    color: COLORS.ink,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  note: {
    color: COLORS.muted,
    marginTop: 12,
    lineHeight: 18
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
  primaryButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    marginTop: 14,
    paddingVertical: 12,
    alignItems: "center"
  },
  primaryButtonText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 15
  },
  buttonDisabled: {
    opacity: 0.55
  },
  buttonPressed: {
    opacity: 0.86
  }
});
