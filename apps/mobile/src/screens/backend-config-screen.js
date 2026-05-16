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

export function BackendConfigScreen({ initialConfig, saving, onSave }) {
  const [baseUrl, setBaseUrl] = useState(initialConfig?.baseUrl || DEFAULT_BACKEND_CONFIG.baseUrl);
  const [authToken, setAuthToken] = useState(initialConfig?.authToken || DEFAULT_BACKEND_CONFIG.authToken);
  const [orgId, setOrgId] = useState(initialConfig?.orgId || DEFAULT_BACKEND_CONFIG.orgId);

  const validationError = useMemo(() => {
    if (!baseUrl.trim()) {
      return "Backend URL is required.";
    }
    if (!authToken.trim()) {
      return "Bearer token is required.";
    }
    if (!orgId.trim()) {
      return "Org ID is required.";
    }
    return "";
  }, [authToken, baseUrl, orgId]);

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.select({ ios: "padding", android: undefined })}
    >
      <Text style={styles.title}>Tradeflow Mobile</Text>
      <Text style={styles.subtitle}>Backend connectivity setup</Text>

      <Text style={styles.label}>Backend Base URL</Text>
      <TextInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!saving}
        onChangeText={setBaseUrl}
        placeholder="http://localhost:4180"
        style={styles.input}
        value={baseUrl}
      />

      <Text style={styles.label}>Bearer Token</Text>
      <TextInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!saving}
        onChangeText={setAuthToken}
        placeholder="dev-local-token"
        style={styles.input}
        value={authToken}
      />

      <Text style={styles.label}>Org ID</Text>
      <TextInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!saving}
        onChangeText={setOrgId}
        placeholder="org-demo"
        style={styles.input}
        value={orgId}
      />

      <Text style={styles.note}>
        Use a LAN IP when testing on a real device. Device localhost is not your backend machine.
      </Text>

      {validationError ? <Text style={styles.errorText}>{validationError}</Text> : null}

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
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#0b1020",
    padding: 20,
    justifyContent: "center"
  },
  title: {
    color: "#f8fafc",
    fontSize: 32,
    fontWeight: "700",
    marginBottom: 4
  },
  subtitle: {
    color: "#bfdbfe",
    fontSize: 16,
    marginBottom: 20
  },
  label: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "600",
    marginBottom: 6,
    marginTop: 10
  },
  input: {
    backgroundColor: "#111827",
    borderColor: "#334155",
    borderRadius: 10,
    borderWidth: 1,
    color: "#f8fafc",
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  note: {
    color: "#94a3b8",
    marginTop: 14,
    lineHeight: 18
  },
  errorText: {
    color: "#fecaca",
    marginTop: 10
  },
  primaryButton: {
    backgroundColor: "#22c55e",
    borderRadius: 10,
    marginTop: 20,
    paddingVertical: 12,
    alignItems: "center"
  },
  primaryButtonText: {
    color: "#052e16",
    fontWeight: "700",
    fontSize: 16
  },
  buttonDisabled: {
    opacity: 0.55
  },
  buttonPressed: {
    opacity: 0.86
  }
});
