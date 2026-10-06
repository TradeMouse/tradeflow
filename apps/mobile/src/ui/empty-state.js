import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { COLORS, RADIUS, SPACING, TYPE } from "./theme.js";

const e = React.createElement;

/**
 * Quiet empty state with one recovery CTA — no illustration chrome.
 */
export function EmptyState({
  title,
  body,
  actionLabel,
  onAction,
  actionDisabled = false,
  style,
  testID
}) {
  return e(
    View,
    {
      testID,
      accessibilityRole: "summary",
      style: [styles.frame, style]
    },
    title ? e(Text, { style: styles.title }, title) : null,
    body ? e(Text, { style: styles.body }, body) : null,
    actionLabel && typeof onAction === "function"
      ? e(
          Pressable,
          {
            accessibilityRole: "button",
            accessibilityLabel: actionLabel,
            disabled: actionDisabled,
            onPress: onAction,
            style: ({ pressed }) => [
              styles.action,
              actionDisabled && styles.actionDisabled,
              pressed && styles.actionPressed
            ]
          },
          e(Text, { style: styles.actionText }, actionLabel)
        )
      : null
  );
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
    borderRadius: RADIUS.default,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.line,
    backgroundColor: COLORS.panel,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.xl,
    marginBottom: SPACING.lg
  },
  title: {
    color: COLORS.ink,
    fontSize: TYPE.heading,
    fontWeight: "700",
    textAlign: "center"
  },
  body: {
    color: COLORS.muted,
    marginTop: SPACING.xs,
    textAlign: "center",
    lineHeight: 20,
    fontSize: TYPE.body
  },
  action: {
    marginTop: SPACING.md,
    backgroundColor: COLORS.accent,
    borderRadius: RADIUS.default,
    paddingHorizontal: SPACING.md,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center"
  },
  actionText: {
    color: COLORS.sidebarText,
    fontWeight: "700",
    fontSize: TYPE.body
  },
  actionDisabled: {
    opacity: 0.5
  },
  actionPressed: {
    opacity: 0.85
  }
});
