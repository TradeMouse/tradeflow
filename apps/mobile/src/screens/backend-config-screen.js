import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View
} from "react-native";
import { DEFAULT_BACKEND_CONFIG } from "../storage/backend-config-store";
import { clearBackendCredentials } from "../storage/local-device-state";
import {
  BackendConfigBillingSection,
  BackendConfigCreateOrgSection,
  BackendConfigDeploymentSection,
  BackendConfigHeroCard,
  BackendConfigPricingSection,
  BackendConfigSessionSection,
  BackendConfigTeamSection
} from "./backend-config-components.js";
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

import { COLORS } from "../ui/theme.js";
import { Banner } from "../ui/banner.js";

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
  clearingWorkspace,
  onSave,
  onValidateConnection,
  onSignIn,
  onSignOut,
  onClearWorkspace,
  onFetchBilling = null,
  onOpenBillingPortal = null,
  onCreateBillingCheckout = null,
  onFetchMembers = null,
  onInviteMember = null,
  onRevokeMember = null,
  onStartFreePilotSignup = null,
  onConfirmFreePilotSignup = null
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
  const [settingsMode, setSettingsMode] = useState("main");
  const [signingIn, setSigningIn] = useState(false);
  const [signInStatus, setSignInStatus] = useState(() => createConnectionStatus());
  const [connectionStatus, setConnectionStatus] = useState(() => createConnectionStatus());
  const [billing, setBilling] = useState(null);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState("");
  const [portalLoading, setPortalLoading] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutPlanId, setCheckoutPlanId] = useState("");
  const [members, setMembers] = useState([]);
  const [seatLimit, setSeatLimit] = useState(0);
  const [seatUsed, setSeatUsed] = useState(0);
  const [canManageMembers, setCanManageMembers] = useState(false);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [invitingMember, setInvitingMember] = useState(false);
  const [lastInvite, setLastInvite] = useState(null);
  const [revokingMemberId, setRevokingMemberId] = useState("");
  const [createOrgName, setCreateOrgName] = useState("");
  const [createOrgEmail, setCreateOrgEmail] = useState("");
  const [createOrgCode, setCreateOrgCode] = useState("");
  const [pendingSignupId, setPendingSignupId] = useState("");
  const [signupStarting, setSignupStarting] = useState(false);
  const [signupConfirming, setSignupConfirming] = useState(false);
  const [signupStatus, setSignupStatus] = useState(() => createConnectionStatus());
  const signupStartInFlightRef = useRef(false);
  const signupConfirmInFlightRef = useRef(false);
  const isAdvancedMode = settingsMode === "advanced";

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

  // The managed profile is already connection-verified by a successful
  // sign-in (see handleSignIn/canRunSignIn below); requiring a *separate*
  // manual connection check for it was a dead end for new users, because the
  // only "Run Connection Check" control lives in the advanced settings
  // section, not on the main screen where sign-in happens. Only the
  // enterprise-custom profile -- which has no built-in sign-in verification
  // step -- still requires an explicit connection check before saving.
  const requiresConnectionCheck = typeof onValidateConnection === "function"
    && deploymentProfile !== DEPLOYMENT_PROFILE_MANAGED;
  const hasValidConnection = connectionStatus.state === "success" && connectionStatus.validatedKey === currentConfigKey;
  const hasSession = Boolean(resolveSessionToken(sessionAuth));
  const canRunConnectionCheck = !saving && !signingIn && !validationError && typeof onValidateConnection === "function";
  const canRunSignIn = !saving
    && !signingIn
    && !validationError
    && typeof onSignIn === "function"
    && bootstrapAccessCode.length > 0;
  const canRunSignOut = !saving && !signingIn && hasSession && typeof onSignOut === "function";
  const canRunClearWorkspace = !saving
    && !signingIn
    && hasSession
    && !clearingWorkspace
    && typeof onClearWorkspace === "function";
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

  const refreshBilling = useCallback(async () => {
    if (typeof onFetchBilling !== "function") {
      setBillingError("Sign in to load plan status.");
      return;
    }
    setBillingLoading(true);
    setBillingError("");
    try {
      const payload = await onFetchBilling();
      setBilling(payload?.billing || payload || null);
    } catch (error) {
      setBilling(null);
      setBillingError(sanitizeString(error?.message, "Couldn't load billing.") || "Couldn't load billing.");
    } finally {
      setBillingLoading(false);
    }
  }, [onFetchBilling]);

  useEffect(() => {
    if (typeof onFetchBilling === "function" && (hasSession || authToken)) {
      void refreshBilling();
    }
  }, [authToken, hasSession, onFetchBilling, refreshBilling]);

  const refreshMembers = useCallback(async () => {
    if (typeof onFetchMembers !== "function") {
      setMembersError("Sign in to manage teammates.");
      return;
    }
    setMembersLoading(true);
    setMembersError("");
    try {
      const payload = await onFetchMembers();
      setMembers(Array.isArray(payload?.members) ? payload.members : []);
      setSeatLimit(Number(payload?.seatLimit) || 0);
      setSeatUsed(Number(payload?.seatUsed) || 0);
      setCanManageMembers(Boolean(payload?.canManage));
    } catch (error) {
      setMembers([]);
      setCanManageMembers(false);
      setMembersError(
        sanitizeString(error?.message, "Couldn't load team.") || "Couldn't load team."
      );
    } finally {
      setMembersLoading(false);
    }
  }, [onFetchMembers]);

  useEffect(() => {
    if (typeof onFetchMembers === "function" && (hasSession || authToken)) {
      void refreshMembers();
    }
  }, [authToken, hasSession, onFetchMembers, refreshMembers]);

  async function handleInviteMember() {
    if (typeof onInviteMember !== "function") {
      setMembersError("Invites are unavailable until the app is connected.");
      return;
    }
    setInvitingMember(true);
    setMembersError("");
    try {
      const payload = await onInviteMember({
        displayName: inviteName
      });
      setLastInvite({
        accessCode: sanitizeString(payload?.accessCode, "") || "",
        inviteLink: sanitizeString(payload?.inviteLink, "") || "",
        member: payload?.member || null
      });
      setInviteName("");
      if (Array.isArray(payload?.members)) {
        setMembers(payload.members);
      }
      if (Number.isFinite(Number(payload?.seatLimit))) {
        setSeatLimit(Number(payload.seatLimit));
      }
      if (Number.isFinite(Number(payload?.seatUsed))) {
        setSeatUsed(Number(payload.seatUsed));
      }
    } catch (error) {
      setMembersError(
        sanitizeString(error?.message, "Couldn't create invite.") || "Couldn't create invite."
      );
    } finally {
      setInvitingMember(false);
    }
  }

  async function handleRevokeMember(member) {
    if (typeof onRevokeMember !== "function") {
      setMembersError("Removing teammates is unavailable until the app is connected.");
      return;
    }
    const memberId = sanitizeString(member?.memberId || member?.userId, "");
    if (!memberId) {
      setMembersError("Missing member id.");
      return;
    }
    setRevokingMemberId(memberId);
    setMembersError("");
    try {
      const payload = await onRevokeMember(memberId);
      if (Array.isArray(payload?.members)) {
        setMembers(payload.members);
      } else {
        await refreshMembers();
      }
      if (Number.isFinite(Number(payload?.seatLimit))) {
        setSeatLimit(Number(payload.seatLimit));
      }
      if (Number.isFinite(Number(payload?.seatUsed))) {
        setSeatUsed(Number(payload.seatUsed));
      }
      if (lastInvite?.member?.memberId === memberId) {
        setLastInvite(null);
      }
    } catch (error) {
      setMembersError(
        sanitizeString(error?.message, "Couldn't remove teammate.") || "Couldn't remove teammate."
      );
    } finally {
      setRevokingMemberId("");
    }
  }

  async function handleManageBilling() {
    if (typeof onOpenBillingPortal !== "function") {
      setBillingError("Billing portal is unavailable until the app is connected.");
      return;
    }
    setPortalLoading(true);
    setBillingError("");
    try {
      const payload = await onOpenBillingPortal();
      const portalUrl = sanitizeString(payload?.portal?.portalUrl || payload?.portalUrl, "");
      if (!portalUrl) {
        throw new Error("Billing portal did not return a URL.");
      }
      await Linking.openURL(portalUrl);
    } catch (error) {
      setBillingError(sanitizeString(error?.message, "Couldn't open billing portal.") || "Couldn't open billing portal.");
    } finally {
      setPortalLoading(false);
    }
  }

  async function handleUpgradePress(planId, interval = "month") {
    if (typeof onCreateBillingCheckout !== "function") {
      setBillingError("Checkout is unavailable until the app is connected.");
      return;
    }
    const requestedPlan = sanitizeString(planId, "pro")?.toLowerCase() || "pro";
    const targetPlan = requestedPlan === "starter" ? "pro" : requestedPlan;
    const targetInterval = sanitizeString(interval, "month")?.toLowerCase() === "year" ? "year" : "month";
    setCheckoutLoading(true);
    setCheckoutPlanId(`${targetPlan}:${targetInterval}`);
    setBillingError("");
    try {
      const payload = await onCreateBillingCheckout({
        planId: targetPlan,
        interval: targetInterval
      });
      const checkoutUrl = sanitizeString(
        payload?.checkout?.checkoutUrl || payload?.checkoutUrl,
        ""
      );
      if (!checkoutUrl) {
        throw new Error("Checkout did not return a URL.");
      }
      if (payload?.billing) {
        setBilling(payload.billing);
      }
      await Linking.openURL(checkoutUrl);
    } catch (error) {
      setBillingError(
        sanitizeString(error?.message, "Couldn't start checkout.") || "Couldn't start checkout."
      );
    } finally {
      setCheckoutLoading(false);
      setCheckoutPlanId("");
    }
  }

  function resetConnectionStatus() {
    setConnectionStatus(createConnectionStatus());
  }

  function clearSessionStateForContextChange() {
    setSessionAuth(null);
    setSignInStatus(createConnectionStatus());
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

  function handleAuthTokenChange(nextValue) {
    setAuthToken(nextValue);
    if (sessionAuth) {
      clearSessionStateForContextChange();
    }
  }

  function handleDeploymentProfileChange(nextProfile) {
    if (nextProfile !== deploymentProfile) {
      clearSessionStateForContextChange();
    }
    setDeploymentProfile(nextProfile);
  }

  function handleCustomBaseUrlChange(nextValue) {
    if (nextValue !== customBaseUrl) {
      clearSessionStateForContextChange();
    }
    setCustomBaseUrl(nextValue);
  }

  function handleCustomOrgIdChange(nextValue) {
    if (nextValue !== customOrgId) {
      clearSessionStateForContextChange();
    }
    setCustomOrgId(nextValue);
  }

  function handleAllowCustomLocalDevChange() {
    clearSessionStateForContextChange();
    setAllowCustomLocalDev((value) => !value);
  }

  function applyPreset(preset, { resetAccessCode = false } = {}) {
    setDeploymentProfile(DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM);
    setCustomBaseUrl(preset.baseUrl);
    setCustomOrgId(preset.orgId);
    setAllowCustomLocalDev(true);
    setAdminMode(true);
    if (resetAccessCode) {
      setAuthToken(DEFAULT_BACKEND_CONFIG.authToken);
    }
    clearSessionStateForContextChange();
    setSignInStatus(createConnectionStatus());
    setSettingsMode("advanced");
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
        const sessionOrgId = sanitizeString(result?.orgId || nextSessionAuth?.orgId, "");
        if (sessionOrgId && deploymentProfile === DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM) {
          setCustomOrgId(sessionOrgId);
        }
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
              orgId: sessionOrgId || activeOrgId,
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

  async function handleStartFreePilotSignup() {
    if (
      typeof onStartFreePilotSignup !== "function"
      || signupStarting
      || signupConfirming
      || signupStartInFlightRef.current
      || signupConfirmInFlightRef.current
    ) {
      return;
    }
    signupStartInFlightRef.current = true;
    setSignupStarting(true);
    setSignupStatus(createConnectionStatus("checking", "Sending confirmation email…"));
    try {
      const payload = await onStartFreePilotSignup({
        orgName: createOrgName,
        email: createOrgEmail
      });
      const nextPendingId = sanitizeString(payload?.pendingSignupId, "");
      if (!nextPendingId) {
        throw new Error("Signup did not return a confirmation id.");
      }
      setPendingSignupId(nextPendingId);
      setCreateOrgCode(sanitizeString(payload?.devCode, "") || "");
      setSignupStatus(createConnectionStatus(
        "success",
        sanitizeString(payload?.note, "Check your email for a confirmation code.")
          || "Check your email for a confirmation code."
      ));
    } catch (error) {
      setSignupStatus(createConnectionStatus(
        "error",
        sanitizeString(error?.message, "Couldn't start signup.") || "Couldn't start signup."
      ));
    } finally {
      signupStartInFlightRef.current = false;
      setSignupStarting(false);
    }
  }

  async function handleConfirmFreePilotSignup() {
    if (
      typeof onConfirmFreePilotSignup !== "function"
      || signupStarting
      || signupConfirming
      || signupStartInFlightRef.current
      || signupConfirmInFlightRef.current
    ) {
      return;
    }
    signupConfirmInFlightRef.current = true;
    setSignupConfirming(true);
    setSignupStatus(createConnectionStatus("checking", "Confirming and creating workspace…"));
    try {
      const payload = await onConfirmFreePilotSignup({
        pendingSignupId,
        code: createOrgCode
      });
      const nextSessionAuth = normalizeSessionAuth(payload?.sessionAuth);
      if (!nextSessionAuth) {
        throw new Error("Workspace created, but sign-in did not return a session.");
      }
      setSessionAuth(nextSessionAuth);
      setAuthToken("");
      setPendingSignupId("");
      setCreateOrgCode("");
      setSignupStatus(createConnectionStatus(
        "success",
        "Workspace created and signed in. Tap Save and Continue."
      ));
      setSignInStatus(createConnectionStatus(
        "success",
        "Session sign-in succeeded. You can continue."
      ));
    } catch (error) {
      setSignupStatus(createConnectionStatus(
        "error",
        sanitizeString(error?.message, "Couldn't confirm signup.") || "Couldn't confirm signup."
      ));
    } finally {
      signupConfirmInFlightRef.current = false;
      setSignupConfirming(false);
    }
  }

  async function handleSignOut() {
    if (!canRunSignOut) {
      return;
    }

    setSigningIn(true);
    try {
      if (typeof onSignOut === "function") {
        await onSignOut(clearBackendCredentials(buildConfigPayload()));
      }
      const cleared = clearBackendCredentials({ authToken, sessionAuth });
      setAuthToken(cleared.authToken);
      setSessionAuth(cleared.sessionAuth);
      setSignInStatus(createConnectionStatus("success", "Signed out. Sign in again to continue."));
      setConnectionStatus(createConnectionStatus());
    } finally {
      setSigningIn(false);
    }
  }

  const openAdvancedSettings = useCallback(() => {
    Keyboard.dismiss?.();
    setSettingsMode("advanced");
  }, []);

  const returnToCoreSettings = useCallback(() => {
    Keyboard.dismiss?.();
    setSettingsMode("main");
  }, []);

  useEffect(() => {
    if (!isAdvancedMode || Platform.OS !== "android") {
      return undefined;
    }

    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      returnToCoreSettings();
      return true;
    });

    return () => subscription.remove();
  }, [isAdvancedMode, returnToCoreSettings]);

  if (isAdvancedMode) {
    return (
      <KeyboardAvoidingView
        style={[styles.screen, styles.advancedScreen]}
        behavior={Platform.select({ ios: "padding", android: undefined })}
      >
        <View style={styles.advancedTopBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to core settings"
            hitSlop={8}
            onPress={returnToCoreSettings}
            style={({ pressed }) => [
              styles.advancedBackButton,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.advancedBackButtonText}>Back to core settings</Text>
          </Pressable>

          <Text style={styles.advancedScreenKicker}>Advanced settings</Text>
          <Text style={styles.advancedScreenTitle}>Deployment and admin</Text>
          <Text style={styles.advancedScreenCopy}>
            Deployment profile, connection checks, and workspace reset.
          </Text>
        </View>

        <ScrollView
          style={[styles.formPanel, styles.advancedFormPanel]}
          contentContainerStyle={styles.formPanelContent}
          keyboardShouldPersistTaps="always"
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        >

          <BackendConfigDeploymentSection
            deploymentProfile={deploymentProfile}
            adminMode={adminMode}
            saving={saving}
            allowCustomLocalDev={allowCustomLocalDev}
            customBaseUrl={customBaseUrl}
            customOrgId={customOrgId}
            managedBaseUrl={MANAGED_DEPLOYMENT.baseUrl}
            managedOrgId={MANAGED_DEPLOYMENT.orgId}
            validationError={validationError}
            connectionStatus={connectionStatus}
            canRunConnectionCheck={canRunConnectionCheck}
            canSave={canSave}
            saveHint={saveHint}
            hasSession={hasSession}
            clearingWorkspace={clearingWorkspace}
            canRunClearWorkspace={canRunClearWorkspace}
            onToggleAdminMode={() => setAdminMode((value) => !value)}
            onSetManagedProfile={() => handleDeploymentProfileChange(DEPLOYMENT_PROFILE_MANAGED)}
            onSetCustomProfile={() => handleDeploymentProfileChange(DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM)}
            onCustomBaseUrlChange={handleCustomBaseUrlChange}
            onCustomOrgIdChange={handleCustomOrgIdChange}
            onToggleLocalDev={handleAllowCustomLocalDevChange}
            onUseEmulatorPreset={() => applyPreset(EMULATOR_PRESET)}
            onUseLocalhostPreset={() => applyPreset(LOCALHOST_PRESET)}
            onRunConnectionCheck={handleConnectionCheck}
            onClearWorkspacePress={onClearWorkspace}
            onSavePress={() => onSave(buildConfigPayload())}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.select({ ios: "padding", android: undefined })}
    >
      <BackendConfigHeroCard hasSession={hasSession} />

      <ScrollView
        style={styles.formPanel}
        contentContainerStyle={styles.formPanelContent}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="always"
      >
        <View style={styles.advancedEntrySection}>
          <Pressable
            disabled={saving || signingIn || clearingWorkspace || signupStarting || signupConfirming}
            onPress={openAdvancedSettings}
            style={({ pressed }) => [
              styles.advancedDisclosureButton,
              (saving || signingIn || clearingWorkspace || signupStarting || signupConfirming) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <View style={styles.advancedDisclosureCopyWrap}>
              <Text style={styles.advancedDisclosureButtonText}>Show advanced setup</Text>
              <Text style={styles.advancedDisclosureButtonCopy}>
                Deployment profile, connection checks, and workspace reset.
              </Text>
            </View>
            <Text style={styles.advancedDisclosureState}>Open</Text>
          </Pressable>
        </View>

        <BackendConfigCreateOrgSection
          visible={!hasSession && typeof onStartFreePilotSignup === "function"}
          orgName={createOrgName}
          email={createOrgEmail}
          verificationCode={createOrgCode}
          pendingSignupId={pendingSignupId}
          creating={signupStarting}
          confirming={signupConfirming}
          status={signupStatus}
          onOrgNameChange={setCreateOrgName}
          onEmailChange={setCreateOrgEmail}
          onVerificationCodeChange={setCreateOrgCode}
          onStartPress={handleStartFreePilotSignup}
          onConfirmPress={handleConfirmFreePilotSignup}
        />

        <BackendConfigSessionSection
          authToken={authToken}
          saving={saving || signupStarting || signupConfirming}
          hasSession={hasSession}
          signingIn={signingIn}
          signInStatus={signInStatus}
          canRunSignIn={canRunSignIn && !signupStarting && !signupConfirming}
          canRunSignOut={canRunSignOut}
          onAuthTokenChange={handleAuthTokenChange}
          onSignInPress={handleSignIn}
          onSignOutPress={handleSignOut}
        />

        <BackendConfigBillingSection
          billing={billing}
          billingLoading={billingLoading}
          billingError={billingError}
          portalLoading={portalLoading}
          checkoutLoading={checkoutLoading}
          checkoutPlanId={checkoutPlanId}
          canManageBilling={typeof onOpenBillingPortal === "function" && (hasSession || Boolean(authToken))}
          canStartCheckout={typeof onCreateBillingCheckout === "function" && (hasSession || Boolean(authToken))}
          onRefreshBilling={refreshBilling}
          onManageBillingPress={handleManageBilling}
          onUpgradePress={handleUpgradePress}
        />

        {typeof onFetchMembers === "function" && (hasSession || Boolean(authToken)) ? (
          <BackendConfigTeamSection
            members={members}
            seatLimit={seatLimit || Number(billing?.seatLimit) || 0}
            seatUsed={seatUsed || Number(billing?.seatUsed) || 0}
            canManage={canManageMembers}
            membersLoading={membersLoading}
            membersError={membersError}
            inviteName={inviteName}
            inviting={invitingMember}
            lastInvite={lastInvite}
            revokingMemberId={revokingMemberId}
            onInviteNameChange={setInviteName}
            onRefreshMembers={refreshMembers}
            onInvitePress={handleInviteMember}
            onRevokePress={handleRevokeMember}
          />
        ) : null}

        <BackendConfigPricingSection
          defaultLaborRate={defaultLaborRate}
          defaultLaborRateAmount={defaultLaborRateAmount}
          saving={saving}
          onDefaultLaborRateChange={setDefaultLaborRate}
        />

        {validationError ? (
          <Banner tone="warning">{validationError}</Banner>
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
    padding: 12,
    justifyContent: "center"
  },
  advancedScreen: {
    justifyContent: "flex-start"
  },
  advancedFormPanel: {
    flex: 1
  },
  heroCard: {
    backgroundColor: COLORS.sidebar,
    borderRadius: 8,
    padding: 14,
    marginBottom: 10
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8
  },
  brandTitle: {
    color: COLORS.sidebarText,
    fontSize: 18,
    fontWeight: "700"
  },
  brandCopy: {
    color: COLORS.brandCopyOnDark
  },
  eyebrow: {
    color: "#8ad8d2",
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase"
  },
  title: {
    color: COLORS.sidebarText,
    fontSize: 22,
    fontWeight: "700",
    marginTop: 2,
    lineHeight: 26
  },
  subtitle: {
    color: "#b8c5bf",
    marginTop: 2,
    lineHeight: 18
  },
  formPanel: {
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 8
  },
  formPanelContent: {
    padding: 12,
    paddingBottom: 18
  },
  advancedEntrySection: {
    marginBottom: 10
  },
  advancedDisclosureButton: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  advancedDisclosureButtonText: {
    color: COLORS.ink,
    fontWeight: "700"
  },
  advancedDisclosureButtonCopy: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2
  },
  advancedDisclosureCopyWrap: {
    flex: 1,
    paddingRight: 12
  },
  advancedDisclosureState: {
    color: COLORS.accentDark,
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase"
  },
  advancedScreenKicker: {
    color: COLORS.accentDark,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
    marginTop: 4,
    textTransform: "uppercase"
  },
  advancedScreenTitle: {
    color: COLORS.ink,
    fontSize: 17,
    fontWeight: "800",
    marginTop: 4
  },
  advancedScreenCopy: {
    color: COLORS.muted,
    lineHeight: 18,
    marginTop: 4,
    marginBottom: 12
  },
  advancedBackButton: {
    alignSelf: "stretch",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.accentWash,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 6
  },
  advancedBackButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700",
    textAlign: "center"
  },
  advancedTopBar: {
    backgroundColor: COLORS.wash,
    borderRadius: 8,
    elevation: 1,
    marginBottom: 10,
    padding: 12,
    position: "relative",
    zIndex: 1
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

