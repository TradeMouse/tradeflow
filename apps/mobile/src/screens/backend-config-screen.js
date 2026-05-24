import React, { useEffect, useMemo, useState } from "react";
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
  goodText: "#136f63",
  goodBg: "rgba(15, 118, 110, 0.11)",
  warnText: "#7a3d06",
  warnBg: "rgba(200, 117, 42, 0.16)"
});

const EMULATOR_PRESET = Object.freeze({
  baseUrl: "http://10.0.2.2:4180",
  orgId: DEFAULT_BACKEND_CONFIG.orgId
});

const LOCALHOST_PRESET = Object.freeze({
  baseUrl: DEFAULT_BACKEND_CONFIG.baseUrl,
  orgId: DEFAULT_BACKEND_CONFIG.orgId
});

function createConnectionStatus(state = "idle", message = "", validatedKey = "") {
  return { state, message, validatedKey };
}

function toConfigKey({ baseUrl, authToken, orgId, sessionAuth }) {
  return [
    String(baseUrl || "").trim(),
    String(authToken || "").trim(),
    String(orgId || "").trim(),
    resolveSessionToken(sessionAuth)
  ].join("|");
}

export function BackendConfigScreen({
  initialConfig,
  saving,
  onSave,
  onValidateConnection,
  onSignIn,
  onSignOut
}) {
  const [baseUrl, setBaseUrl] = useState(initialConfig?.baseUrl || DEFAULT_BACKEND_CONFIG.baseUrl);
  const [authToken, setAuthToken] = useState(initialConfig?.authToken || DEFAULT_BACKEND_CONFIG.authToken);
  const [orgId, setOrgId] = useState(initialConfig?.orgId || DEFAULT_BACKEND_CONFIG.orgId);
  const [sessionAuth, setSessionAuth] = useState(() => normalizeSessionAuth(initialConfig?.sessionAuth));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signInStatus, setSignInStatus] = useState(() => createConnectionStatus());
  const [connectionStatus, setConnectionStatus] = useState(() => createConnectionStatus());

  const currentConfigKey = useMemo(
    () => toConfigKey({ baseUrl, authToken, orgId, sessionAuth }),
    [authToken, baseUrl, orgId, sessionAuth]
  );

  useEffect(() => {
    if (
      connectionStatus.validatedKey
      && connectionStatus.validatedKey !== currentConfigKey
      && connectionStatus.state !== "checking"
    ) {
      setConnectionStatus(createConnectionStatus());
    }
  }, [connectionStatus.state, connectionStatus.validatedKey, currentConfigKey]);

  useEffect(() => {
    if (
      signInStatus.validatedKey
      && signInStatus.validatedKey !== currentConfigKey
      && signInStatus.state !== "checking"
    ) {
      setSignInStatus(createConnectionStatus());
    }
  }, [currentConfigKey, signInStatus.state, signInStatus.validatedKey]);

  const validationError = useMemo(() => {
    if (!authToken.trim() && !resolveSessionToken(sessionAuth)) {
      return "Access code is required.";
    }

    if (!showAdvanced) {
      return "";
    }

    if (!baseUrl.trim()) {
      return "Server address is required.";
    }

    if (!orgId.trim()) {
      return "Company workspace is required.";
    }

    return "";
  }, [authToken, baseUrl, orgId, sessionAuth, showAdvanced]);

  const requiresConnectionCheck = typeof onValidateConnection === "function";
  const hasValidConnection = connectionStatus.state === "success" && connectionStatus.validatedKey === currentConfigKey;
  const hasSession = Boolean(resolveSessionToken(sessionAuth));
  const canRunConnectionCheck = !saving && !signingIn && !validationError && typeof onValidateConnection === "function";
  const canRunSignIn = !saving
    && !signingIn
    && typeof onSignIn === "function"
    && authToken.trim().length > 0;
  const canRunSignOut = !saving && !signingIn && hasSession && typeof onSignOut === "function";
  const requiresSessionForStandardFlow = !showAdvanced;
  const hasSignInPrereq = !requiresSessionForStandardFlow || hasSession;
  const canSave = !saving
    && !validationError
    && hasSignInPrereq
    && (!requiresConnectionCheck || hasValidConnection);
  const saveHint = resolveSaveHint({
    validationError,
    requiresConnectionCheck,
    hasValidConnection,
    hasSignInPrereq,
    requiresSessionForStandardFlow
  });

  function resetConnectionStatus() {
    setConnectionStatus(createConnectionStatus());
  }

  function applyPreset(preset, { resetAccessCode = false } = {}) {
    setBaseUrl(preset.baseUrl);
    setOrgId(preset.orgId);
    if (resetAccessCode) {
      setAuthToken(DEFAULT_BACKEND_CONFIG.authToken);
      setSessionAuth(null);
    }
    setSignInStatus(createConnectionStatus());
    setShowAdvanced(true);
    resetConnectionStatus();
  }

  async function handleConnectionCheck() {
    if (!canRunConnectionCheck) {
      return;
    }

    setConnectionStatus(createConnectionStatus("checking", "Checking connection..."));

    try {
      const result = await onValidateConnection({ baseUrl, authToken, orgId, sessionAuth });
      if (result?.ok) {
        setConnectionStatus(
          createConnectionStatus(
            "success",
            result.message || "Connection looks good. You can continue.",
            currentConfigKey
          )
        );
        return;
      }

      setConnectionStatus(
        createConnectionStatus(
          "error",
          result?.message || "Couldn't verify setup. Check your info and try again."
        )
      );
    } catch {
      setConnectionStatus(
        createConnectionStatus("error", "Couldn't verify setup. Check your info and try again.")
      );
    }
  }

  async function handleSignIn() {
    if (!canRunSignIn) {
      return;
    }

    setSigningIn(true);
    setSignInStatus(createConnectionStatus("checking", "Signing in..."));

    try {
      const result = await onSignIn({ baseUrl, authToken, orgId, sessionAuth });
      if (result?.ok && result?.sessionAuth) {
        const nextSessionAuth = normalizeSessionAuth(result.sessionAuth);
        setSessionAuth(nextSessionAuth);
        setSignInStatus(
          createConnectionStatus(
            "success",
            result.message || "Session sign-in succeeded.",
            toConfigKey({
              baseUrl,
              authToken,
              orgId,
              sessionAuth: nextSessionAuth
            })
          )
        );
        return;
      }

      setSignInStatus(
        createConnectionStatus(
          "error",
          result?.message || "Sign-in did not complete. Check your details and retry."
        )
      );
    } catch {
      setSignInStatus(
        createConnectionStatus("error", "Sign-in did not complete. Check your details and retry.")
      );
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    if (!canRunSignOut) {
      return;
    }

    setSigningIn(true);
    try {
      if (typeof onSignOut === "function") {
        await onSignOut({ baseUrl, authToken, orgId, sessionAuth });
      }
      setSessionAuth(null);
      setSignInStatus(createConnectionStatus("success", "Signed out. Sign in again to continue."));
      setConnectionStatus(createConnectionStatus());
    } finally {
      setSigningIn(false);
    }
  }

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
            <Text style={styles.brandCopy}>Crew setup</Text>
          </View>
        </View>
        <Text style={styles.eyebrow}>Get Started</Text>
        <Text style={styles.title}>App Setup</Text>
        <Text style={styles.subtitle}>Enter your company access code to connect.</Text>
      </View>

      <View style={styles.formPanel}>
        <Text style={styles.label}>Access Code</Text>
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setAuthToken}
          placeholder="Enter access code"
          placeholderTextColor="#8a9892"
          style={styles.input}
          value={authToken}
        />
        <Text style={styles.note}>
          {hasSession
            ? "Session is active."
            : "Enter your access code and sign in to start a secure session."}
        </Text>

        <View style={styles.sessionRow}>
          <Text style={styles.sessionText}>
            {hasSession ? "Session status: Active" : "Session status: Not signed in"}
          </Text>
          {hasSession ? (
            <Pressable
              disabled={!canRunSignOut}
              onPress={handleSignOut}
              style={({ pressed }) => [
                styles.sessionAction,
                !canRunSignOut && styles.buttonDisabled,
                pressed && styles.buttonPressed
              ]}
            >
              <Text style={styles.sessionActionText}>Sign Out</Text>
            </Pressable>
          ) : null}
        </View>

        <Pressable
          disabled={!canRunSignIn}
          onPress={handleSignIn}
          style={({ pressed }) => [
            styles.tertiaryButton,
            !canRunSignIn && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.tertiaryButtonText}>
            {signingIn ? "Signing In..." : "Sign In"}
          </Text>
        </Pressable>

        {signInStatus.state === "success" ? (
          <View style={styles.successBanner}>
            <Text style={styles.successText}>{signInStatus.message}</Text>
          </View>
        ) : null}

        {signInStatus.state === "error" ? (
          <View style={styles.warningBanner}>
            <Text style={styles.warningText}>{signInStatus.message}</Text>
          </View>
        ) : null}

        <Text style={styles.subLabel}>Recommended Setup</Text>
        <View style={styles.presetRow}>
          <Pressable
            disabled={saving}
            onPress={() => applyPreset(EMULATOR_PRESET)}
            style={({ pressed }) => [styles.presetButton, saving && styles.buttonDisabled, pressed && styles.buttonPressed]}
          >
            <Text style={styles.presetButtonText}>Use Emulator Setup</Text>
          </Pressable>
          <Pressable
            disabled={saving}
            onPress={() => applyPreset(LOCALHOST_PRESET)}
            style={({ pressed }) => [styles.presetButton, saving && styles.buttonDisabled, pressed && styles.buttonPressed]}
          >
            <Text style={styles.presetButtonText}>Use Localhost Setup</Text>
          </Pressable>
        </View>

        <Pressable
          disabled={saving}
          onPress={() => setShowAdvanced((value) => !value)}
          style={({ pressed }) => [styles.advancedToggle, pressed && styles.buttonPressed]}
        >
          <Text style={styles.advancedToggleText}>
            {showAdvanced ? "Hide Advanced Setup" : "Show Advanced Setup"}
          </Text>
        </Pressable>

        {showAdvanced ? (
          <View style={styles.advancedPanel}>
            <Text style={styles.label}>Server Address</Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              editable={!saving}
              onChangeText={setBaseUrl}
              placeholder="https://api.tradeflow.example"
              placeholderTextColor="#8a9892"
              style={styles.input}
              value={baseUrl}
            />

            <Text style={styles.label}>Company Workspace</Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              editable={!saving}
              onChangeText={setOrgId}
              placeholder="workspace code"
              placeholderTextColor="#8a9892"
              style={styles.input}
              value={orgId}
            />

            <Text style={styles.note}>
              Android emulator uses `10.0.2.2`. Physical device uses your computer LAN IP.
            </Text>
          </View>
        ) : (
          <Text style={styles.note}>
            Most users only need an access code. Ask your admin for advanced setup details.
          </Text>
        )}

        {validationError ? (
          <View style={styles.warningBanner}>
            <Text style={styles.warningText}>{validationError}</Text>
          </View>
        ) : null}

        <Pressable
          disabled={!canRunConnectionCheck || connectionStatus.state === "checking"}
          onPress={handleConnectionCheck}
          style={({ pressed }) => [
            styles.secondaryButton,
            (!canRunConnectionCheck || connectionStatus.state === "checking") && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.secondaryButtonText}>
            {connectionStatus.state === "checking" ? "Checking..." : "Run Connection Check"}
          </Text>
        </Pressable>

        {connectionStatus.state === "success" ? (
          <View style={styles.successBanner}>
            <Text style={styles.successText}>{connectionStatus.message}</Text>
          </View>
        ) : null}

        {connectionStatus.state === "error" ? (
          <View style={styles.warningBanner}>
            <Text style={styles.warningText}>{connectionStatus.message}</Text>
            <Text style={styles.fixStep}>Quick fixes:</Text>
            <View style={styles.fixActionRow}>
              <Pressable
                onPress={() => applyPreset(EMULATOR_PRESET, { resetAccessCode: true })}
                style={({ pressed }) => [styles.fixActionButton, pressed && styles.buttonPressed]}
              >
                <Text style={styles.fixActionText}>Reset to Emulator Setup</Text>
              </Pressable>
              <Pressable
                onPress={() => setShowAdvanced(true)}
                style={({ pressed }) => [styles.fixActionButton, pressed && styles.buttonPressed]}
              >
                <Text style={styles.fixActionText}>Open Advanced</Text>
              </Pressable>
            </View>
            <Pressable
              disabled={connectionStatus.state === "checking" || !canRunConnectionCheck}
              onPress={handleConnectionCheck}
              style={({ pressed }) => [styles.retryButton, (!canRunConnectionCheck || connectionStatus.state === "checking") && styles.buttonDisabled, pressed && styles.buttonPressed]}
            >
              <Text style={styles.retryButtonText}>Retry Connection Check</Text>
            </Pressable>
          </View>
        ) : null}

        {saveHint ? <Text style={styles.note}>{saveHint}</Text> : null}

        <Pressable
          disabled={!canSave}
          onPress={() => onSave({ baseUrl, authToken, orgId, sessionAuth })}
          style={({ pressed }) => [
            styles.primaryButton,
            !canSave && styles.buttonDisabled,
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
  subLabel: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 12,
    marginBottom: 6,
    textTransform: "uppercase"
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
  presetRow: {
    flexDirection: "row",
    marginBottom: 8
  },
  presetButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 10,
    marginRight: 8
  },
  presetButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700",
    fontSize: 12
  },
  advancedToggle: {
    marginTop: 8,
    alignSelf: "flex-start",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  advancedToggleText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  advancedPanel: {
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.line,
    paddingTop: 2
  },
  note: {
    color: COLORS.muted,
    marginTop: 12,
    lineHeight: 18
  },
  sessionRow: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  sessionText: {
    color: COLORS.ink,
    fontSize: 12,
    fontWeight: "600"
  },
  sessionAction: {
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: "#ffffff"
  },
  sessionActionText: {
    color: COLORS.ink,
    fontSize: 12,
    fontWeight: "700"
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
  fixStep: {
    color: COLORS.warnText,
    marginTop: 6,
    marginBottom: 4,
    fontWeight: "700"
  },
  fixActionRow: {
    flexDirection: "row",
    marginBottom: 8
  },
  fixActionButton: {
    backgroundColor: "rgba(255,255,255,0.75)",
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginRight: 8
  },
  fixActionText: {
    color: COLORS.warnText,
    fontWeight: "700",
    fontSize: 12
  },
  retryButton: {
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "#d59b5f",
    alignItems: "center"
  },
  retryButtonText: {
    color: COLORS.warnText,
    fontWeight: "700"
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
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    marginTop: 12,
    paddingVertical: 11,
    alignItems: "center"
  },
  tertiaryButton: {
    backgroundColor: "#ffffff",
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8,
    marginTop: 10,
    paddingVertical: 11,
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  tertiaryButtonText: {
    color: COLORS.ink,
    fontWeight: "700"
  },
  buttonDisabled: {
    opacity: 0.55
  },
  buttonPressed: {
    opacity: 0.86
  }
});

function normalizeSessionAuth(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const accessToken = sanitizeString(value.accessToken, "");
  if (!accessToken) {
    return null;
  }

  const normalized = {
    accessToken
  };
  const optionalFields = ["refreshToken", "expiresAt", "issuedAt", "subject", "tokenType"];
  for (const field of optionalFields) {
    const fieldValue = sanitizeString(value[field], "");
    if (fieldValue) {
      normalized[field] = fieldValue;
    }
  }
  return normalized;
}

function resolveSessionToken(sessionAuth) {
  return sanitizeString(sessionAuth?.accessToken, "");
}

function resolveSaveHint({
  validationError,
  requiresConnectionCheck,
  hasValidConnection,
  hasSignInPrereq,
  requiresSessionForStandardFlow
}) {
  if (validationError) {
    return "";
  }

  if (!hasSignInPrereq && requiresSessionForStandardFlow) {
    return "Sign in before saving and continuing.";
  }

  if (requiresConnectionCheck && !hasValidConnection) {
    return "Run Connection Check before saving.";
  }

  return "";
}

function sanitizeString(value, fallback) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
