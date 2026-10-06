import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { COLORS, RADIUS, SPACING, TYPE } from "./theme.js";

const e = React.createElement;

/**
 * Shared loading language for cold open and inline refresh.
 */
export function LoadingState({
  title,
  body,
  size = "large",
  compact = false,
  style,
  testID
}) {
  if (compact) {
    return e(
      View,
      {
        testID,
        accessibilityRole: "progressbar",
        style: [styles.compact, style]
      },
      e(ActivityIndicator, { color: COLORS.accent, size: "small" }),
      title ? e(Text, { style: styles.compactText }, title) : null
    );
  }

  return e(
    View,
    {
      testID,
      accessibilityRole: "progressbar",
      style: [styles.card, style]
    },
    e(ActivityIndicator, { color: COLORS.accent, size }),
    title ? e(Text, { style: styles.title }, title) : null,
    body ? e(Text, { style: styles.body }, body) : null
  );
}

const styles = StyleSheet.create({
  card: {
    width: "100%",
    maxWidth: 360,
    alignItems: "center",
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: RADIUS.soft,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.lg
  },
  title: {
    color: COLORS.ink,
    marginTop: SPACING.sm,
    fontSize: TYPE.heading,
    fontWeight: "700",
    textAlign: "center"
  },
  body: {
    color: COLORS.muted,
    lineHeight: 20,
    marginTop: SPACING.xs,
    textAlign: "center",
    fontSize: TYPE.body
  },
  compact: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.panel,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: RADIUS.default,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs
  },
  compactText: {
    color: COLORS.ink,
    marginLeft: SPACING.xs,
    fontSize: TYPE.caption,
    fontWeight: "600"
  }
});
