import React from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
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
  accentWash: "#dbece8",
  goodText: "#136f63",
  goodBg: "rgba(15, 118, 110, 0.11)",
  warnText: "#7a3d06",
  warnBg: "rgba(200, 117, 42, 0.16)"
});

// The screen still threads workspace-reset controls through the session card.
// Keep a small in-module bridge so the advanced deployment block can own the
// destructive action without widening the current call sites in this slice.
let latestClearWorkspaceControls = {
  canRunClearWorkspace: false,
  clearingWorkspace: false,
  onClearWorkspacePress: null
};

function registerClearWorkspaceControls({
  canRunClearWorkspace,
  clearingWorkspace,
  onClearWorkspacePress
}) {
  latestClearWorkspaceControls = {
    canRunClearWorkspace: Boolean(canRunClearWorkspace),
    clearingWorkspace: Boolean(clearingWorkspace),
    onClearWorkspacePress: typeof onClearWorkspacePress === "function" ? onClearWorkspacePress : null
  };
}

function getClearWorkspaceControls() {
  return latestClearWorkspaceControls;
}

export function BackendConfigHeroCard() {
  return (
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
  );
}

export function BackendConfigSessionSection({
  authToken,
  saving,
  hasSession,
  signingIn,
  clearingWorkspace,
  signInStatus,
  canRunSignIn,
  canRunSignOut,
  canRunClearWorkspace,
  onAuthTokenChange,
  onSignInPress,
  onSignOutPress,
  onClearWorkspacePress
}) {
  registerClearWorkspaceControls({
    canRunClearWorkspace,
    clearingWorkspace,
    onClearWorkspacePress
  });

  return (
    <>
      <Text style={styles.label}>Workspace Invite or Access Code</Text>
      <TextInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!saving}
        onChangeText={onAuthTokenChange}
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
            onPress={onSignOutPress}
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
        onPress={onSignInPress}
        style={({ pressed }) => [
          styles.tertiaryButton,
          !canRunSignIn && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.tertiaryButtonText}>{signingIn ? "Joining..." : "Join Workspace"}</Text>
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
    </>
  );
}

export function BackendConfigPricingSection({
  defaultLaborRate,
  defaultLaborRateAmount,
  saving,
  onDefaultLaborRateChange
}) {
  return (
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
        onChangeText={onDefaultLaborRateChange}
        placeholder="e.g. 125"
        placeholderTextColor="#8a9892"
        style={styles.input}
        value={defaultLaborRate}
      />
      <Text style={styles.note}>
        Leave this blank to fall back to the trade-specific starter rate.
      </Text>
    </View>
  );
}

export function BackendConfigDeploymentSection({
  deploymentProfile,
  adminMode,
  showAdvanced,
  showSaveButton = true,
  saving,
  allowCustomLocalDev,
  customBaseUrl,
  customOrgId,
  managedBaseUrl,
  managedOrgId,
  validationError,
  connectionStatus,
  canRunConnectionCheck,
  canSave,
  saveHint,
  onToggleAdminMode,
  onToggleShowAdvanced,
  onSetManagedProfile,
  onSetCustomProfile,
  onCustomBaseUrlChange,
  onCustomOrgIdChange,
  onToggleLocalDev,
  onUseEmulatorPreset,
  onUseLocalhostPreset,
  onRunConnectionCheck,
  onSavePress
}) {
  const clearWorkspaceControls = getClearWorkspaceControls();

  return (
    <View style={styles.sectionCard}>
      <View style={styles.sectionHeaderRow}>
        <View style={styles.sectionHeaderCopy}>
          <Text style={styles.sectionKicker}>Advanced settings</Text>
          <Text style={styles.sectionTitle}>Deployment and maintenance</Text>
        </View>
      </View>
      <Text style={styles.sectionCopy}>
        Only admins should change these settings. They control the backend endpoint, local dev access, and workspace reset.
      </Text>

      <Text style={styles.subLabel}>Deployment Profile</Text>
      <View style={styles.profileRow}>
        <Pressable
          disabled={saving || deploymentProfile === "managed"}
          onPress={onSetManagedProfile}
          style={({ pressed }) => [
            styles.profileButton,
            deploymentProfile === "managed" && styles.profileButtonActive,
            (saving || deploymentProfile === "managed") && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text
            style={[
              styles.profileButtonText,
              deploymentProfile === "managed" && styles.profileButtonTextActive
            ]}
          >
            Managed
          </Text>
        </Pressable>
        <Pressable
          disabled={saving || (!adminMode && deploymentProfile !== "enterprise_custom")}
          onPress={onSetCustomProfile}
          style={({ pressed }) => [
            styles.profileButton,
            deploymentProfile === "enterprise_custom" && styles.profileButtonActive,
            (saving || (!adminMode && deploymentProfile !== "enterprise_custom")) && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text
            style={[
              styles.profileButtonText,
              deploymentProfile === "enterprise_custom" && styles.profileButtonTextActive
            ]}
          >
            Enterprise Custom
          </Text>
        </Pressable>
      </View>
      <Text style={styles.note}>
        {deploymentProfile === "managed"
          ? "Managed profile keeps server details controlled and simple for standard crews."
          : "Enterprise custom profile is intended for admin-managed deployments."}
      </Text>

      <Pressable
        disabled={saving}
        onPress={onToggleAdminMode}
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

      {deploymentProfile === "managed" ? (
        <View style={styles.readOnlyPanel}>
          <Text style={styles.readOnlyLabel}>Managed Server</Text>
          <Text style={styles.readOnlyValue}>{managedBaseUrl}</Text>
          <Text style={styles.readOnlyLabel}>Managed Workspace</Text>
          <Text style={styles.readOnlyValue}>{managedOrgId}</Text>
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
            onChangeText={onCustomBaseUrlChange}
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
            onChangeText={onCustomOrgIdChange}
            placeholder="workspace code"
            placeholderTextColor="#8a9892"
            style={styles.input}
            value={customOrgId}
          />

          <Pressable
            disabled={saving || !adminMode}
            onPress={onToggleLocalDev}
            style={({ pressed }) => [
              styles.localDevToggle,
              allowCustomLocalDev && styles.localDevToggleActive,
              (saving || !adminMode) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.localDevToggleText}>
              {allowCustomLocalDev ? "Local Dev Loopback: Allowed" : "Local Dev Loopback: Blocked"}
            </Text>
          </Pressable>

          <Text style={styles.subLabel}>Custom Endpoint Presets</Text>
          <View style={styles.presetRow}>
            <Pressable
              disabled={saving || !adminMode}
              onPress={onUseEmulatorPreset}
              style={({ pressed }) => [
                styles.presetButton,
                (saving || !adminMode) && styles.buttonDisabled,
                pressed && styles.buttonPressed
              ]}
            >
              <Text style={styles.presetButtonText}>Use Emulator Setup</Text>
            </Pressable>
            <Pressable
              disabled={saving || !adminMode}
              onPress={onUseLocalhostPreset}
              style={({ pressed }) => [
                styles.presetButton,
                (saving || !adminMode) && styles.buttonDisabled,
                pressed && styles.buttonPressed
              ]}
            >
              <Text style={styles.presetButtonText}>Use Localhost Setup</Text>
            </Pressable>
          </View>

          <Text style={styles.note}>
            Non-local custom endpoints must use https and a domain hostname.
          </Text>
        </View>
      )}

      {validationError ? (
        <View style={styles.warningBanner}>
          <Text style={styles.warningText}>{validationError}</Text>
        </View>
      ) : null}

      <Pressable
        disabled={!canRunConnectionCheck || connectionStatus.state === "checking"}
        onPress={onRunConnectionCheck}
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
              onPress={onUseEmulatorPreset}
              style={({ pressed }) => [styles.fixActionButton, pressed && styles.buttonPressed]}
            >
              <Text style={styles.fixActionText}>Reset to Emulator Setup</Text>
            </Pressable>
          </View>
          <Pressable
            disabled={connectionStatus.state === "checking" || !canRunConnectionCheck}
            onPress={onRunConnectionCheck}
            style={({ pressed }) => [
              styles.retryButton,
              (!canRunConnectionCheck || connectionStatus.state === "checking") && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.retryButtonText}>Retry Connection Check</Text>
          </Pressable>
        </View>
      ) : null}

      {hasSession ? (
        <>
          <Text style={styles.subLabel}>Workspace Maintenance</Text>
          <Pressable
            disabled={!canRunClearWorkspace}
            onPress={onClearWorkspacePress}
            style={({ pressed }) => [
              styles.dangerButton,
              !canRunClearWorkspace && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.dangerButtonText}>
              {clearingWorkspace ? "Clearing..." : "Clear Workspace Data"}
            </Text>
          </Pressable>
        </>
      ) : null}

      {showSaveButton && saveHint ? <Text style={styles.note}>{saveHint}</Text> : null}

      {showSaveButton ? (
        <Pressable
          disabled={!canSave}
          onPress={onSavePress}
          style={({ pressed }) => [
            styles.primaryButton,
            !canSave && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.primaryButtonText}>{saving ? "Saving..." : "Save and Continue"}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function formatLaborRate(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return "";
  }

  return `$${amount.toFixed(2)}`;
}

const styles = StyleSheet.create({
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
  label: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
    marginTop: 8
  },
  note: {
    color: COLORS.muted,
    marginTop: 12,
    lineHeight: 18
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
  dangerButton: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d59b5f",
    backgroundColor: "rgba(200, 117, 42, 0.08)",
    paddingVertical: 10,
    alignItems: "center"
  },
  dangerButtonText: {
    color: COLORS.warnText,
    fontSize: 12,
    fontWeight: "700"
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
  tertiaryButtonText: {
    color: COLORS.ink,
    fontWeight: "700"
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
  subLabel: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 12,
    marginBottom: 6,
    textTransform: "uppercase"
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
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    marginTop: 12,
    paddingVertical: 11,
    alignItems: "center"
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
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
  buttonDisabled: {
    opacity: 0.55
  },
  buttonPressed: {
    opacity: 0.86
  }
});
