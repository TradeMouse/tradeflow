import React, { useEffect, useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { DEFAULT_BACKEND_CONFIG } from "../storage/backend-config-store";
import {
  DEFAULT_BACKEND_POLICY,
  DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
  DEPLOYMENT_PROFILE_MANAGED,
  normalizeDeploymentProfile,
  resolveManagedBackendConfig,
  validateDeploymentProfileConfig
} from "../storage/backend-config-policy";
import { parseBootstrapAccessCode } from "../utils/bootstrap-access-code.js";
import { sanitizeString } from "../utils/sanitize.js";
import { normalizeSessionAuth, resolveSessionToken } from "../utils/session-auth.js";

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

const EXPO_MANAGED_BASE_URL = sanitizeString(process.env.EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL, "");
const DEFAULT_RUNTIME_MANAGED_BASE_URL = EXPO_MANAGED_BASE_URL || (
  Platform.OS === "android"
    ? "http://10.0.2.2:4180"
    : DEFAULT_BACKEND_POLICY.managedBaseUrl
);

const MANAGED_DEFAULTS = resolveManagedBackendConfig({
  ...DEFAULT_BACKEND_POLICY,
  managedBaseUrl: DEFAULT_RUNTIME_MANAGED_BASE_URL
});

const EMULATOR_PRESET = Object.freeze({
  baseUrl: Platform.OS === "android" ? "http://10.0.2.2:4180" : "http://localhost:4180",
  orgId: DEFAULT_BACKEND_CONFIG.orgId
});

const LOCALHOST_PRESET = Object.freeze({
  baseUrl: "http://localhost:4180",
  orgId: DEFAULT_BACKEND_CONFIG.orgId
});

const MANAGED_DEPLOYMENT = MANAGED_DEFAULTS;

function createConnectionStatus(state = "idle", message = "", validatedKey = "") {
  return { state, message, validatedKey };
}

function toConfigKey({
  deploymentProfile,
  baseUrl,
  authToken,
  orgId,
  sessionAuth,
  allowCustomLocalDev
}) {
  return [
    String(deploymentProfile || "").trim(),
    String(baseUrl || "").trim(),
    String(authToken || "").trim(),
    String(orgId || "").trim(),
    resolveSessionToken(sessionAuth),
    allowCustomLocalDev ? "local-dev:on" : "local-dev:off"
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
  const [deploymentProfile, setDeploymentProfile] = useState(
    normalizeDeploymentProfile(initialConfig?.deploymentProfile)
  );
  const [customBaseUrl, setCustomBaseUrl] = useState(
    initialConfig?.customBaseUrl || initialConfig?.baseUrl || MANAGED_DEPLOYMENT.baseUrl
  );
  const [customOrgId, setCustomOrgId] = useState(
    initialConfig?.customOrgId || initialConfig?.orgId || MANAGED_DEPLOYMENT.orgId
  );
  const [allowCustomLocalDev, setAllowCustomLocalDev] = useState(
    Boolean(initialConfig?.allowCustomLocalDev)
  );
  const [defaultLaborRate, setDefaultLaborRate] = useState(
    initialConfig?.defaultLaborRate === null || initialConfig?.defaultLaborRate === undefined
      ? ""
      : String(initialConfig.defaultLaborRate)
  );
  const [adminMode, setAdminMode] = useState(false);
  const [authToken, setAuthToken] = useState(initialConfig?.authToken || DEFAULT_BACKEND_CONFIG.authToken);
  const [sessionAuth, setSessionAuth] = useState(() => normalizeSessionAuth(initialConfig?.sessionAuth));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signInStatus, setSignInStatus] = useState(() => createConnectionStatus());
  const [connectionStatus, setConnectionStatus] = useState(() => createConnectionStatus());

  const activeBaseUrl = deploymentProfile === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM
    ? customBaseUrl
    : MANAGED_DEPLOYMENT.baseUrl;
  const activeOrgId = deploymentProfile === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM
    ? customOrgId
    : MANAGED_DEPLOYMENT.orgId;

  const profileValidation = useMemo(() => {
    return validateDeploymentProfileConfig({
      deploymentProfile,
      customBaseUrl,
      customOrgId,
      allowCustomLocalDev
    }, {
      policy: {
        ...DEFAULT_BACKEND_POLICY,
        allowCustomLocalDev
      }
    });
  }, [allowCustomLocalDev, customBaseUrl, customOrgId, deploymentProfile]);

  const currentConfigKey = useMemo(
    () => toConfigKey({
      deploymentProfile,
      baseUrl: activeBaseUrl,
      authToken,
      orgId: activeOrgId,
      sessionAuth,
      allowCustomLocalDev
    }),
    [activeBaseUrl, activeOrgId, allowCustomLocalDev, authToken, deploymentProfile, sessionAuth]
  );
  const bootstrapAccessCode = useMemo(
    () => parseBootstrapAccessCode(authToken),
    [authToken]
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
    if (!bootstrapAccessCode && !resolveSessionToken(sessionAuth)) {
      return "Workspace invite or access code is required.";
    }

    if (!profileValidation.ok) {
      return profileValidation.error;
    }

    return "";
  }, [bootstrapAccessCode, profileValidation.error, profileValidation.ok, sessionAuth]);

  const requiresConnectionCheck = typeof onValidateConnection === "function";
  const hasValidConnection = connectionStatus.state === "success" && connectionStatus.validatedKey === currentConfigKey;
  const hasSession = Boolean(resolveSessionToken(sessionAuth));
  const canRunConnectionCheck = !saving && !signingIn && !validationError && typeof onValidateConnection === "function";
  const canRunSignIn = !saving
    && !signingIn
    && !validationError
    && typeof onSignIn === "function"
    && bootstrapAccessCode.length > 0;
  const canRunSignOut = !saving && !signingIn && hasSession && typeof onSignOut === "function";
  const requiresSessionForStandardFlow = deploymentProfile === DEPLOYMENT_PROFILE_MANAGED;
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
  const defaultLaborRateAmount = normalizeOptionalMoney(defaultLaborRate);

  function resetConnectionStatus() {
    setConnectionStatus(createConnectionStatus());
  }

  function buildConfigPayload(nextSessionAuth = sessionAuth, nextAuthToken = authToken) {
    return {
      deploymentProfile,
      baseUrl: activeBaseUrl,
      orgId: activeOrgId,
      customBaseUrl,
      customOrgId,
      allowCustomLocalDev,
      defaultLaborRate: normalizeOptionalMoney(defaultLaborRate),
      authToken: nextAuthToken,
      sessionAuth: nextSessionAuth
    };
  }

  function applyPreset(preset, { resetAccessCode = false } = {}) {
    setDeploymentProfile(DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM);
    setCustomBaseUrl(preset.baseUrl);
    setCustomOrgId(preset.orgId);
    setAllowCustomLocalDev(true);
    setAdminMode(true);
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
      const result = await onValidateConnection(buildConfigPayload());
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
      const nextAuthToken = deploymentProfile === DEPLOYMENT_PROFILE_MANAGED
        ? bootstrapAccessCode
        : authToken;
      const result = await onSignIn(buildConfigPayload(sessionAuth, nextAuthToken));
      if (result?.ok && result?.sessionAuth) {
        const nextSessionAuth = normalizeSessionAuth(result.sessionAuth);
        setSessionAuth(nextSessionAuth);
        if (deploymentProfile === DEPLOYMENT_PROFILE_MANAGED) {
          setAuthToken("");
        }
        setSignInStatus(
          createConnectionStatus(
            "success",
            result.message || "Session sign-in succeeded. You can continue.",
            toConfigKey({
              deploymentProfile,
              baseUrl: activeBaseUrl,
              authToken: deploymentProfile === DEPLOYMENT_PROFILE_MANAGED ? "" : authToken,
              orgId: activeOrgId,
              sessionAuth: nextSessionAuth,
              allowCustomLocalDev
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
        await onSignOut(buildConfigPayload());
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
            <Text style={styles.brandCopy}>Join workspace</Text>
          </View>
        </View>
        <Text style={styles.eyebrow}>Get Started</Text>
        <Text style={styles.title}>Join your workspace</Text>
        <Text style={styles.subtitle}>Paste the invite link or access code your admin gave you.</Text>
      </View>

      <ScrollView
        style={styles.formPanel}
        contentContainerStyle={styles.formPanelContent}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.label}>Workspace Invite or Access Code</Text>
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={!saving}
          onChangeText={setAuthToken}
          placeholder="Paste invite link or access code"
          placeholderTextColor="#8a9892"
          style={styles.input}
          value={authToken}
        />
        <Text style={styles.note}>
          {hasSession
            ? "Session is active. The workspace code is no longer needed."
            : "Enter the invite link or workspace code, then sign in to start a secure session."}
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
            {signingIn ? "Joining..." : "Join Workspace"}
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

        <Text style={styles.subLabel}>Deployment Profile</Text>
        <View style={styles.profileRow}>
          <Pressable
            disabled={saving || deploymentProfile === DEPLOYMENT_PROFILE_MANAGED}
            onPress={() => setDeploymentProfile(DEPLOYMENT_PROFILE_MANAGED)}
            style={({ pressed }) => [
              styles.profileButton,
              deploymentProfile === DEPLOYMENT_PROFILE_MANAGED && styles.profileButtonActive,
              (saving || deploymentProfile === DEPLOYMENT_PROFILE_MANAGED) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text
              style={[
                styles.profileButtonText,
                deploymentProfile === DEPLOYMENT_PROFILE_MANAGED && styles.profileButtonTextActive
              ]}
            >
              Managed
            </Text>
          </Pressable>
          <Pressable
            disabled={saving || (!adminMode && deploymentProfile !== DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM)}
            onPress={() => setDeploymentProfile(DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM)}
            style={({ pressed }) => [
              styles.profileButton,
              deploymentProfile === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM && styles.profileButtonActive,
              (saving || (!adminMode && deploymentProfile !== DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM)) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text
              style={[
                styles.profileButtonText,
                deploymentProfile === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM && styles.profileButtonTextActive
              ]}
            >
              Enterprise Custom
            </Text>
          </Pressable>
        </View>
        <Text style={styles.note}>
          {deploymentProfile === DEPLOYMENT_PROFILE_MANAGED
            ? "Managed profile keeps server details controlled and simple for standard crews."
            : "Enterprise custom profile is intended for admin-managed deployments."}
        </Text>

        <View style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <View style={styles.sectionHeaderCopy}>
              <Text style={styles.sectionKicker}>Organization pricing</Text>
              <Text style={styles.sectionTitle}>Default labor rate</Text>
            </View>
            {defaultLaborRateAmount !== null ? (
              <View style={styles.rateBadge}>
                <Text style={styles.rateBadgeLabel}>Saved default</Text>
                <Text style={styles.rateBadgeValue}>
                  {formatLaborRate(defaultLaborRateAmount)}/hr
                </Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.sectionCopy}>
            Set one default rate for the organization. New jobs and voice-capture drafts use it first,
            while individual jobs can still be adjusted after capture.
          </Text>
          <Text style={styles.label}>Organization Default Labor Rate</Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            keyboardType="decimal-pad"
            onChangeText={setDefaultLaborRate}
            placeholder="e.g. 125"
            placeholderTextColor="#8a9892"
            style={styles.input}
            value={defaultLaborRate}
          />
          <Text style={styles.note}>
            Leave this blank to fall back to the trade-specific starter rate.
          </Text>
        </View>

        <Pressable
          disabled={saving}
          onPress={() => setAdminMode((value) => !value)}
          style={({ pressed }) => [
            styles.adminToggle,
            adminMode && styles.adminToggleActive,
            saving && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.adminToggleText}>
            {adminMode ? "Admin Mode: Unlocked" : "Unlock Admin Mode"}
          </Text>
        </Pressable>

        <Pressable
          disabled={saving}
          onPress={() => setShowAdvanced((value) => !value)}
          style={({ pressed }) => [styles.advancedToggle, pressed && styles.buttonPressed]}
        >
          <Text style={styles.advancedToggleText}>
            {showAdvanced ? "Hide Deployment Settings" : "Show Deployment Settings"}
          </Text>
        </Pressable>

        {showAdvanced ? (
          <View style={styles.advancedPanel}>
            {deploymentProfile === DEPLOYMENT_PROFILE_MANAGED ? (
              <View style={styles.readOnlyPanel}>
                <Text style={styles.readOnlyLabel}>Managed Server</Text>
                <Text style={styles.readOnlyValue}>{MANAGED_DEPLOYMENT.baseUrl}</Text>
                <Text style={styles.readOnlyLabel}>Managed Workspace</Text>
                <Text style={styles.readOnlyValue}>{MANAGED_DEPLOYMENT.orgId}</Text>
                <Text style={styles.note}>
                  Standard setup uses the invite link or access code plus sign-in only. No custom endpoint editing is required.
                </Text>
              </View>
            ) : (
              <View>
                {!adminMode ? (
                  <View style={styles.warningBanner}>
                    <Text style={styles.warningText}>
                      Admin mode is required to edit enterprise custom endpoints.
                    </Text>
                  </View>
                ) : null}

                <Text style={styles.label}>Custom Server Address</Text>
                <TextInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!saving && adminMode}
                  onChangeText={setCustomBaseUrl}
                  placeholder="https://api.tradeflow.example"
                  placeholderTextColor="#8a9892"
                  style={styles.input}
                  value={customBaseUrl}
                />

                <Text style={styles.label}>Custom Workspace</Text>
                <TextInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!saving && adminMode}
                  onChangeText={setCustomOrgId}
                  placeholder="workspace code"
                  placeholderTextColor="#8a9892"
                  style={styles.input}
                  value={customOrgId}
                />

                <Pressable
                  disabled={saving || !adminMode}
                  onPress={() => setAllowCustomLocalDev((value) => !value)}
                  style={({ pressed }) => [
                    styles.localDevToggle,
                    allowCustomLocalDev && styles.localDevToggleActive,
                    (saving || !adminMode) && styles.buttonDisabled,
                    pressed && styles.buttonPressed
                  ]}
                >
                  <Text style={styles.localDevToggleText}>
                    {allowCustomLocalDev
                      ? "Local Dev Loopback: Allowed"
                      : "Local Dev Loopback: Blocked"}
                  </Text>
                </Pressable>

                <Text style={styles.subLabel}>Custom Endpoint Presets</Text>
                <View style={styles.presetRow}>
                  <Pressable
                    disabled={saving || !adminMode}
                    onPress={() => applyPreset(EMULATOR_PRESET)}
                    style={({ pressed }) => [styles.presetButton, (saving || !adminMode) && styles.buttonDisabled, pressed && styles.buttonPressed]}
                  >
                    <Text style={styles.presetButtonText}>Use Emulator Setup</Text>
                  </Pressable>
                  <Pressable
                    disabled={saving || !adminMode}
                    onPress={() => applyPreset(LOCALHOST_PRESET)}
                    style={({ pressed }) => [styles.presetButton, (saving || !adminMode) && styles.buttonDisabled, pressed && styles.buttonPressed]}
                  >
                    <Text style={styles.presetButtonText}>Use Localhost Setup</Text>
                  </Pressable>
                </View>

                <Text style={styles.note}>
                  Non-local custom endpoints must use https and a domain hostname.
                </Text>
              </View>
            )}
          </View>
        ) : (
          <Text style={styles.note}>
            Most crews only need the invite link or access code and sign-in. Ask your admin before changing deployment settings.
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
          onPress={() => onSave(buildConfigPayload())}
          style={({ pressed }) => [
            styles.primaryButton,
            !canSave && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.primaryButtonText}>{saving ? "Saving..." : "Save and Continue"}</Text>
        </Pressable>
      </ScrollView>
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
    borderRadius: 10
  },
  formPanelContent: {
    padding: 14,
    paddingBottom: 20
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
  profileRow: {
    flexDirection: "row",
    marginBottom: 6
  },
  profileButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 10,
    marginRight: 8,
    backgroundColor: "#ffffff",
    alignItems: "center"
  },
  profileButtonActive: {
    backgroundColor: COLORS.accentWash,
    borderColor: "#9dc9c2"
  },
  profileButtonText: {
    color: COLORS.ink,
    fontWeight: "700",
    fontSize: 12
  },
  profileButtonTextActive: {
    color: COLORS.accentDark
  },
  adminToggle: {
    marginTop: 8,
    alignSelf: "flex-start",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#ffffff",
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  adminToggleActive: {
    backgroundColor: COLORS.accentWash,
    borderColor: "#9dc9c2"
  },
  adminToggleText: {
    color: COLORS.ink,
    fontWeight: "700"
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
  readOnlyPanel: {
    marginTop: 8
  },
  readOnlyLabel: {
    color: COLORS.muted,
    fontSize: 12,
    textTransform: "uppercase",
    fontWeight: "700",
    marginTop: 8
  },
  readOnlyValue: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 3
  },
  localDevToggle: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    paddingHorizontal: 10,
    paddingVertical: 9,
    backgroundColor: "#ffffff"
  },
  localDevToggleActive: {
    backgroundColor: COLORS.accentWash,
    borderColor: "#9dc9c2"
  },
  localDevToggleText: {
    color: COLORS.ink,
    fontWeight: "700",
    fontSize: 12
  },
  note: {
    color: COLORS.muted,
    marginTop: 12,
    lineHeight: 18
  },
  sectionCard: {
    marginTop: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#d6e4de",
    backgroundColor: "#f8fbf9",
    padding: 14
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between"
  },
  sectionHeaderCopy: {
    flex: 1
  },
  sectionKicker: {
    color: COLORS.accentDark,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
    textTransform: "uppercase"
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: "800",
    marginTop: 3
  },
  sectionCopy: {
    color: COLORS.muted,
    lineHeight: 18,
    marginTop: 8
  },
  rateBadge: {
    minWidth: 116,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#b9d6cf",
    backgroundColor: COLORS.accentWash,
    paddingHorizontal: 10,
    paddingVertical: 8,
    alignItems: "flex-start"
  },
  rateBadgeLabel: {
    color: COLORS.accentDark,
    fontSize: 11,
    fontWeight: "800",
    textTransform: "uppercase"
  },
  rateBadgeValue: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: "800",
    marginTop: 3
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

function normalizeOptionalMoney(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }

  return Math.round(parsed * 100) / 100;
}

function formatLaborRate(value) {
  const amount = normalizeOptionalMoney(value);
  if (amount === null) {
    return "";
  }

  return `$${amount.toFixed(2)}`;
}

