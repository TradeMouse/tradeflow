import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { logUiError } from "./user-facing-error";

const e = React.createElement;

const COLORS = Object.freeze({
  wash: "#eef3ef",
  ink: "#16211d",
  muted: "#66736d",
  line: "#dce4df",
  panel: "#ffffff",
  sidebar: "#17231f",
  sidebarText: "#f7fbf8",
  accent: "#0f766e",
  accentDark: "#0b504b",
  accentWash: "#dbece8",
  warnText: "#7a3d06",
  warnBg: "rgba(200, 117, 42, 0.16)"
});

export class ScreenErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      error: null
    };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    logUiError(this.props.context || "screen_render", error);
  }

  handleRetry = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      const title = this.props.title || "Screen failed to load";
      const body = this.props.message || "Tradeflow hit a rendering error while opening this screen.";
      const showDismiss = typeof this.props.onDismiss === "function";

      return e(
        View,
        { style: styles.screen },
        e(
          View,
          { style: styles.card },
          e(Text, { style: styles.title }, title),
          e(Text, { style: styles.body }, body),
          e(
            View,
            { style: styles.actionRow },
            e(
              Pressable,
              {
                onPress: this.handleRetry,
                style: ({ pressed }) => [styles.primaryButton, pressed && styles.buttonPressed]
              },
              e(Text, { style: styles.primaryButtonText }, "Retry")
            ),
            showDismiss
              ? e(
                Pressable,
                {
                  onPress: this.props.onDismiss,
                  style: ({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]
                },
                e(Text, { style: styles.secondaryButtonText }, this.props.dismissLabel || "Back to jobs")
              )
              : null
          )
        )
      );
    }

    return this.props.children;
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.wash,
    padding: 16,
    justifyContent: "center"
  },
  card: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.panel,
    padding: 16
  },
  title: {
    color: COLORS.ink,
    fontSize: 18,
    fontWeight: "800"
  },
  body: {
    color: COLORS.muted,
    lineHeight: 18,
    marginTop: 8
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: 14
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginRight: 8,
    marginBottom: 8
  },
  primaryButtonText: {
    color: COLORS.sidebarText,
    fontWeight: "700"
  },
  secondaryButton: {
    backgroundColor: COLORS.accentWash,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8
  },
  secondaryButtonText: {
    color: COLORS.accentDark,
    fontWeight: "700"
  },
  buttonPressed: {
    opacity: 0.86
  }
});
