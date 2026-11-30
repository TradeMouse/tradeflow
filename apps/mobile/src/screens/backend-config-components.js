import React from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import {
  DEPLOYMENT_PROFILE_ENTERPRISE_CUSTOM,
  DEPLOYMENT_PROFILE_MANAGED
} from "../storage/backend-config-policy.js";

import { BrandMark } from "../ui/brand-mark.js";
import { Banner } from "../ui/banner.js";
import { COLORS, RADIUS, SPACING } from "../ui/theme.js";

export function BackendConfigHeroCard({ hasSession = false } = {}) {
  return (
    <View style={styles.heroCard}>
      <View style={styles.brandRow}>
        <BrandMark size={40} />
        <View>
          <Text style={styles.brandTitle}>tradeflow</Text>
          <Text style={styles.brandCopy}>Crew setup</Text>
        </View>
      </View>
      <Text style={styles.eyebrow}>Get Started</Text>
      <Text style={styles.title}>{hasSession ? "Workspace setup" : "Create or join"}</Text>
      <Text style={styles.subtitle}>
        {hasSession
          ? "Your workspace session is active. Manage plan, team, and pricing below."
          : "Create a free workspace with your work email, or join with an invite code."}
      </Text>
    </View>
  );
}

export function BackendConfigCreateOrgSection({
  visible = true,
  orgName,
  email,
  verificationCode,
  pendingSignupId,
  creating,
  confirming,
  status,
  onOrgNameChange,
  onEmailChange,
  onVerificationCodeChange,
  onStartPress,
  onConfirmPress
}) {
  if (!visible) {
    return null;
  }

  const awaitingCode = Boolean(pendingSignupId);
  const canStart = !creating
    && !confirming
    && String(orgName || "").trim().length > 1
    && String(email || "").includes("@")
    && typeof onStartPress === "function";
  const canConfirm = !creating
    && !confirming
    && awaitingCode
    && String(verificationCode || "").trim().length >= 4
    && typeof onConfirmPress === "function";

  return (
    <View style={styles.sectionCard}>
      <View style={styles.sectionHeaderRow}>
        <View style={styles.sectionHeaderCopy}>
          <Text style={styles.sectionKicker}>New shop</Text>
          <Text style={styles.sectionTitle}>Create workspace</Text>
        </View>
      </View>
      <Text style={styles.sectionCopy}>
        Start on Free (3 voice estimates a month). We email a confirmation code — no org is created until you confirm.
      </Text>

      <Text style={styles.label}>Company / shop name</Text>
      <TextInput
        autoCapitalize="words"
        autoCorrect={false}
        editable={!creating && !confirming}
        onChangeText={onOrgNameChange}
        placeholder="Acme Plumbing"
        placeholderTextColor="#8a9892"
        style={styles.input}
        value={orgName}
      />

      <Text style={styles.label}>Work email</Text>
      <TextInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!creating && !confirming}
        keyboardType="email-address"
        onChangeText={onEmailChange}
        placeholder="you@yourshop.com"
        placeholderTextColor="#8a9892"
        style={styles.input}
        value={email}
      />
      <Text style={styles.note}>
        One free workspace per email. Temporary or disposable addresses are blocked.
      </Text>

      <Pressable
        disabled={!canStart}
        onPress={onStartPress}
        style={({ pressed }) => [
          styles.primaryButton,
          !canStart && styles.buttonDisabled,
          pressed && styles.buttonPressed
        ]}
      >
        <Text style={styles.primaryButtonText}>
          {creating ? "Sending code…" : awaitingCode ? "Resend code" : "Email me a code"}
        </Text>
      </Pressable>

      {awaitingCode ? (
        <>
          <Text style={styles.label}>Confirmation code</Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!creating && !confirming}
            keyboardType="number-pad"
            onChangeText={onVerificationCodeChange}
            placeholder="6-digit code"
            placeholderTextColor="#8a9892"
            style={styles.input}
            value={verificationCode}
          />
          <Pressable
            disabled={!canConfirm}
            onPress={onConfirmPress}
            style={({ pressed }) => [
              styles.secondaryButton,
              !canConfirm && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.secondaryButtonText}>
              {confirming ? "Creating workspace…" : "Confirm and create"}
            </Text>
          </Pressable>
        </>
      ) : null}

      {status?.state === "success" ? (
        <Banner tone="success">{status.message}</Banner>
      ) : null}
      {status?.state === "error" ? (
        <Banner tone="warning">{status.message}</Banner>
      ) : null}
    </View>
  );
}

export function BackendConfigSessionSection({
  authToken,
  saving,
  hasSession,
  signingIn,
  signInStatus,
  canRunSignIn,
  canRunSignOut,
  onAuthTokenChange,
  onSignInPress,
  onSignOutPress
}) {
  return (
    <>
      <Text style={styles.label}>Access Code</Text>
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
          ? "Session is active. You can keep working."
          : "Enter the code, then sign in to continue."}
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
        <Banner tone="success">{signInStatus.message}</Banner>
      ) : null}

      {signInStatus.state === "error" ? (
        <Banner tone="warning">{signInStatus.message}</Banner>
      ) : null}
    </>
  );
}

/** True when org is not on an active or trialing Pro subscription. Legacy Starter counts as paid. */
export function shouldOfferUpgradeCheckout(billing) {
  if (!billing || typeof billing !== "object") {
    return false;
  }
  const planId = String(billing.planId || "").trim().toLowerCase();
  const status = String(billing.billingStatus || "").trim().toLowerCase();
  const paidPlan = planId === "starter" || planId === "pro";
  return !(paidPlan && (status === "active" || status === "trialing"));
}

function voiceEstimateLine(billing) {
  if (!billing || typeof billing !== "object") {
    return "";
  }
  if (billing.voiceEstimatesUnlimited === true) {
    const used = Number(billing.voiceEstimatesUsedPeriod) || 0;
    return used > 0
      ? `Unlimited voice estimates · ${used} this month`
      : "Unlimited voice estimates";
  }
  const limit = Number(billing.voiceEstimatesIncludedMonthly);
  if (!Number.isFinite(limit)) {
    return "";
  }
  const used = Number(billing.voiceEstimatesUsedPeriod) || 0;
  const remaining = Number.isFinite(Number(billing.voiceEstimatesRemaining))
    ? Number(billing.voiceEstimatesRemaining)
    : Math.max(0, limit - used);
  return `${used} of ${limit} voice estimates used this month · ${remaining} left`;
}

export function BackendConfigBillingSection({
  billing,
  billingLoading,
  billingError,
  portalLoading,
  checkoutLoading = false,
  checkoutPlanId = "",
  canManageBilling,
  canStartCheckout = false,
  onRefreshBilling,
  onManageBillingPress,
  onUpgradePress = null
}) {
  const statusLabel = billing?.billingStatus
    ? String(billing.billingStatus).replace(/_/g, " ")
    : "unknown";
  const planLabel = billing?.planDisplayName || billing?.planId || "Free";
  const entitled = billing?.entitled !== false;
  const smsLine = billing && Number.isFinite(Number(billing.smsIncludedMonthly))
    ? `${Number(billing.smsUsedPeriod) || 0} / ${Number(billing.smsIncludedMonthly) || 0} SMS this period`
    : "";
  const estimateLine = voiceEstimateLine(billing);
  const voiceCapReached = Boolean(
    billing
    && billing.voiceEstimatesUnlimited !== true
    && Number.isFinite(Number(billing.voiceEstimatesIncludedMonthly))
    && Number(billing.voiceEstimatesRemaining) === 0
  );
  const showUpgrade = shouldOfferUpgradeCheckout(billing);
  const hasStripeCustomer = Boolean(billing?.hasStripeCustomer || billing?.stripeCustomerId);
  const showManageBilling = Boolean(
    canManageBilling && (!showUpgrade || hasStripeCustomer)
  );
  const upgradeBusy = Boolean(checkoutLoading);
  const activeCheckoutPlan = String(checkoutPlanId || "").trim().toLowerCase();

  return (
    <View style={styles.sectionCard}>
      <View style={styles.sectionHeaderRow}>
        <View style={styles.sectionHeaderCopy}>
          <Text style={styles.sectionKicker}>Workspace</Text>
          <Text style={styles.sectionTitle}>Plan & billing</Text>
        </View>
      </View>
      <Text style={styles.sectionCopy}>
        Tradeflow subscription for this organization. Customer deposit checkouts are separate.
      </Text>

      {billingLoading && !billing ? (
        <Text style={styles.note}>Loading plan…</Text>
      ) : null}

      {billing ? (
        <>
          <Text style={styles.label}>Current plan</Text>
          <Text style={styles.sessionText}>
            {planLabel} · {statusLabel}
            {billing.graceActive ? " (payment grace)" : ""}
          </Text>
          <Text style={styles.note}>
            {entitled
              ? "Send, voice, and deposits are available on this plan."
              : "Send, voice, and deposits are paused until billing is updated."}
          </Text>
          {estimateLine ? <Text style={styles.note}>{estimateLine}</Text> : null}
          {smsLine ? <Text style={styles.note}>{smsLine}</Text> : null}
        </>
      ) : null}

      {voiceCapReached ? (
        <Banner tone="warning">
          {`Free includes ${Number(billing.voiceEstimatesIncludedMonthly)} voice estimates a month. Upgrade to Pro for unlimited estimates.`}
        </Banner>
      ) : null}

      {billingError ? <Banner tone="warning">{billingError}</Banner> : null}

      {showUpgrade ? (
        <>
          <Pressable
            disabled={!canStartCheckout || upgradeBusy}
            onPress={() => {
              if (typeof onUpgradePress === "function") {
                onUpgradePress("pro", "month");
              }
            }}
            style={({ pressed }) => [
              styles.primaryButton,
              (!canStartCheckout || upgradeBusy) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.primaryButtonText}>
              {upgradeBusy && activeCheckoutPlan === "pro:month"
                ? "Opening checkout…"
                : "Start 14-day Pro trial"}
            </Text>
          </Pressable>
          <Pressable
            disabled={!canStartCheckout || upgradeBusy}
            onPress={() => {
              if (typeof onUpgradePress === "function") {
                onUpgradePress("pro", "year");
              }
            }}
            style={({ pressed }) => [
              styles.secondaryButton,
              (!canStartCheckout || upgradeBusy) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.secondaryButtonText}>
              {upgradeBusy && activeCheckoutPlan === "pro:year"
                ? "Opening checkout…"
                : "Pro annual — $288/yr"}
            </Text>
          </Pressable>
          <Text style={styles.note}>
            Pro is $29/month after the 14-day trial, or $288/year ($24/month). Checkout opens in your browser. Crew, for extra people, is coming soon.
          </Text>
        </>
      ) : null}

      <View style={styles.sessionRow}>
        <Pressable
          disabled={billingLoading}
          onPress={onRefreshBilling}
          style={({ pressed }) => [
            styles.sessionAction,
            billingLoading && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.sessionActionText}>{billingLoading ? "Refreshing…" : "Refresh"}</Text>
        </Pressable>
        {showManageBilling ? (
          <Pressable
            disabled={!canManageBilling || portalLoading || upgradeBusy}
            onPress={onManageBillingPress}
            style={({ pressed }) => [
              styles.sessionAction,
              (!canManageBilling || portalLoading || upgradeBusy) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.sessionActionText}>
              {portalLoading ? "Opening…" : "Manage billing"}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {showManageBilling ? (
        <Text style={styles.note}>
          Manage billing opens the Stripe Customer Portal in your browser.
        </Text>
      ) : null}
    </View>
  );
}

export function BackendConfigTeamSection({
  members = [],
  seatLimit = 0,
  seatUsed = 0,
  canManage = false,
  membersLoading = false,
  membersError = "",
  inviteName = "",
  inviting = false,
  lastInvite = null,
  revokingMemberId = "",
  onInviteNameChange,
  onRefreshMembers,
  onInvitePress,
  onRevokePress
}) {
  const visibleMembers = Array.isArray(members)
    ? members.filter((member) => String(member?.status || "") !== "revoked")
    : [];
  const seatsLabel = seatLimit > 0
    ? `${Number(seatUsed) || visibleMembers.length} / ${seatLimit} seats`
    : `${visibleMembers.length} member(s)`;

  return (
    <View style={styles.sectionCard}>
      <View style={styles.sectionHeaderRow}>
        <View style={styles.sectionHeaderCopy}>
          <Text style={styles.sectionKicker}>Workspace</Text>
          <Text style={styles.sectionTitle}>Team</Text>
        </View>
      </View>
      <Text style={styles.sectionCopy}>
        {seatLimit === 1
          ? "Free and Pro include one person. Crew, for extra people, is coming soon."
          : "Invite teammates with a one-time access code. They join in the app the same way you did."}
      </Text>
      <Text style={styles.note}>{seatsLabel}</Text>
      {seatLimit !== 1 ? (
        <Text style={styles.note}>Crew — coming soon for extra people.</Text>
      ) : null}

      {membersLoading && visibleMembers.length === 0 ? (
        <Text style={styles.note}>Loading team…</Text>
      ) : null}

      {visibleMembers.map((member) => {
        const memberId = String(member?.memberId || member?.userId || "");
        const status = String(member?.status || "active");
        const role = String(member?.role || "member");
        const label = String(member?.displayName || member?.userId || "Member");
        const busy = Boolean(revokingMemberId) && revokingMemberId === memberId;
        return (
          <View key={memberId || label} style={styles.memberRow}>
            <View style={styles.memberCopy}>
              <Text style={styles.sessionText}>{label}</Text>
              <Text style={styles.note}>
                {role}
                {status === "invited" ? " · invite pending" : ""}
                {status === "active" && member?.joinedAt ? " · joined" : ""}
              </Text>
            </View>
            {canManage && role !== "owner" ? (
              <Pressable
                disabled={busy || membersLoading || inviting}
                onPress={() => {
                  if (typeof onRevokePress === "function") {
                    onRevokePress(member);
                  }
                }}
                style={({ pressed }) => [
                  styles.memberRemoveAction,
                  (busy || membersLoading || inviting) && styles.buttonDisabled,
                  pressed && styles.buttonPressed
                ]}
              >
                <Text style={styles.memberRemoveActionText}>{busy ? "Removing…" : "Remove"}</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}

      {membersError ? <Banner tone="warning">{membersError}</Banner> : null}

      {lastInvite?.accessCode ? (
        <View style={styles.inviteResultPanel}>
          <Text style={styles.label}>Share this invite</Text>
          <Text style={styles.sessionText} selectable>
            {lastInvite.accessCode}
          </Text>
          {lastInvite.inviteLink ? (
            <Text style={styles.note} selectable>
              {lastInvite.inviteLink}
            </Text>
          ) : null}
          <Text style={styles.note}>Shown once here — copy it before leaving this screen.</Text>
        </View>
      ) : null}

      {canManage && seatLimit !== 1 ? (
        <>
          <Text style={styles.label}>Invite teammate</Text>
          <TextInput
            autoCapitalize="words"
            autoCorrect={false}
            editable={!inviting && !membersLoading}
            onChangeText={onInviteNameChange}
            placeholder="Name (optional)"
            placeholderTextColor="#8a9892"
            style={styles.input}
            value={inviteName}
          />
          <Pressable
            disabled={inviting || membersLoading}
            onPress={onInvitePress}
            style={({ pressed }) => [
              styles.primaryButton,
              (inviting || membersLoading) && styles.buttonDisabled,
              pressed && styles.buttonPressed
            ]}
          >
            <Text style={styles.primaryButtonText}>
              {inviting ? "Creating invite…" : "Create invite"}
            </Text>
          </Pressable>
        </>
      ) : canManage ? null : (
        <Text style={styles.note}>Only workspace owners can add or remove teammates.</Text>
      )}

      <View style={styles.sessionRow}>
        <Pressable
          disabled={membersLoading || inviting}
          onPress={onRefreshMembers}
          style={({ pressed }) => [
            styles.sessionAction,
            (membersLoading || inviting) && styles.buttonDisabled,
            pressed && styles.buttonPressed
          ]}
        >
          <Text style={styles.sessionActionText}>
            {membersLoading ? "Refreshing…" : "Refresh team"}
          </Text>
        </Pressable>
      </View>
    </View>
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
  showSaveButton = true,
  saving,
  hasSession,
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
  onSetManagedProfile,
  onSetCustomProfile,
  onCustomBaseUrlChange,
  onCustomOrgIdChange,
  onToggleLocalDev,
  onUseEmulatorPreset,
  onUseLocalhostPreset,
  onRunConnectionCheck,
  canRunClearWorkspace,
  clearingWorkspace,
  onClearWorkspacePress,
  onSavePress
}) {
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
          disabled={saving || deploymentProfile === DEPLOYMENT_PROFILE_MANAGED}
          onPress={onSetManagedProfile}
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
          onPress={onSetCustomProfile}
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

      {deploymentProfile === DEPLOYMENT_PROFILE_MANAGED ? (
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
            <Banner tone="warning">
              Admin mode is required to edit enterprise custom endpoints.
            </Banner>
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
        <Banner tone="warning">{validationError}</Banner>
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
        <Banner tone="success">{connectionStatus.message}</Banner>
      ) : null}

      {connectionStatus.state === "error" ? (
        <Banner tone="warning">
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
        </Banner>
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
    color: COLORS.accentWash,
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
    color: COLORS.brandCopyOnDark,
    marginTop: 2,
    lineHeight: 18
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
    paddingVertical: 10,
    alignItems: "center"
  },
  tertiaryButtonText: {
    color: COLORS.ink,
    fontWeight: "700"
  },
  sectionCard: {
    marginTop: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d6e4de",
    backgroundColor: "#f8fbf9",
    padding: 12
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
    fontSize: 15,
    fontWeight: "800",
    marginTop: 3
  },
  sectionCopy: {
    color: COLORS.muted,
    lineHeight: 18,
    marginTop: 8
  },
  memberRow: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#d6e4de",
    paddingTop: 10
  },
  memberCopy: {
    flex: 1,
    paddingRight: 8
  },
  memberRemoveAction: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d59b5f",
    backgroundColor: "rgba(200, 117, 42, 0.08)",
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  memberRemoveActionText: {
    color: COLORS.warnText,
    fontSize: 12,
    fontWeight: "700"
  },
  inviteResultPanel: {
    marginTop: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#b9d6cf",
    backgroundColor: COLORS.accentWash,
    padding: 10
  },
  rateBadge: {
    minWidth: 104,
    borderRadius: 8,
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
