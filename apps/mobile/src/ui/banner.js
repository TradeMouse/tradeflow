import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { COLORS, RADIUS, SPACING, TYPE } from "./theme.js";

const e = React.createElement;

const TONE_STYLES = Object.freeze({
  error: Object.freeze({
    container: { borderColor: "#E0A090", backgroundColor: COLORS.dangerBg },
    title: { color: COLORS.danger },
    body: { color: COLORS.danger }
  }),
  warning: Object.freeze({
    container: { borderColor: "#D59B5F", backgroundColor: COLORS.warningBg },
    title: { color: COLORS.warningText },
    body: { color: COLORS.warningText }
  }),
  info: Object.freeze({
    container: { borderColor: COLORS.line, backgroundColor: COLORS.accentWash },
    title: { color: COLORS.accentDark },
    body: { color: COLORS.accentDark }
  }),
  success: Object.freeze({
    container: { borderColor: "#8FBEA3", backgroundColor: COLORS.goodBg },
    title: { color: COLORS.goodText },
    body: { color: COLORS.goodText }
  })
});

/**
 * Compact field banner — one tone, optional title + recovery action.
 * Prefer a single interrupting banner on screen at a time.
 */
export function Banner({
  tone = "info",
  title,
  children,
  actionLabel,
  onAction,
  actionDisabled = false,
  style,
  testID
}) {
  const toneStyle = TONE_STYLES[tone] || TONE_STYLES.info;
  const body = typeof children === "string" ? children : null;
  const customChildren = typeof children === "string" ? null : children;

  return e(
    View,
    {
      testID,
      accessibilityRole: "summary",
      style: [styles.banner, toneStyle.container, style]
    },
    title
      ? e(Text, { style: [styles.title, toneStyle.title] }, title)
      : null,
    body ? e(Text, { style: [styles.body, toneStyle.body] }, body) : null,
    customChildren,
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
          e(Text, { style: [styles.actionText, toneStyle.title] }, actionLabel)
        )
      : null
  );
}

const styles = StyleSheet.create({
  banner: {
    borderRadius: RADIUS.default,
    borderWidth: 1,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    marginBottom: SPACING.sm
  },
  title: {
    fontSize: TYPE.caption,
    fontWeight: "700"
  },
  body: {
    fontSize: TYPE.caption,
    marginTop: 2,
    lineHeight: 18
  },
  action: {
    alignSelf: "flex-start",
    marginTop: SPACING.xs,
    paddingVertical: SPACING.xxs,
    paddingHorizontal: SPACING.xs,
    borderRadius: RADIUS.tight,
    backgroundColor: "rgba(255, 255, 255, 0.45)"
  },
  actionText: {
    fontWeight: "700",
    fontSize: TYPE.caption
  },
  actionDisabled: {
    opacity: 0.5
  },
  actionPressed: {
    opacity: 0.85
  }
});
