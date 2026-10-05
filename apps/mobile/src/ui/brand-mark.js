import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { COLORS, RADIUS } from "./theme.js";

const e = React.createElement;

let markSource = null;
try {
  // Metro resolves PNG assets; Node unit tests stub or catch this require.
  markSource = require("../../assets/brand/tradeflow-mark-128.png");
} catch (_error) {
  markSource = null;
}

/**
 * Real logo mark (replaces the CSS “TF” square).
 */
export function BrandMark({ size = 40, style }) {
  const frameStyle = [
    styles.frame,
    { width: size, height: size, borderRadius: RADIUS.default },
    style
  ];

  if (markSource && Image) {
    return e(
      View,
      { style: frameStyle, accessibilityRole: "image", accessibilityLabel: "Tradeflow" },
      e(Image, {
        source: markSource,
        style: { width: size, height: size, borderRadius: RADIUS.default },
        resizeMode: "cover"
      })
    );
  }

  // Fallback mark geometry when assets are unavailable (e.g. Node tests).
  const stroke = Math.max(2, Math.round(size * 0.08));
  const line = (top) =>
    e(View, {
      key: String(top),
      style: {
        position: "absolute",
        left: size * 0.22,
        right: size * 0.22,
        top,
        height: stroke,
        borderRadius: stroke,
        backgroundColor: COLORS.sidebarText
      }
    });

  return e(
    View,
    { style: frameStyle, accessibilityRole: "image", accessibilityLabel: "Tradeflow" },
    e(View, {
      style: {
        position: "absolute",
        top: size * 0.16,
        right: size * 0.16,
        width: size * 0.22,
        height: size * 0.07,
        borderRadius: 99,
        backgroundColor: COLORS.brandSignal
      }
    }),
    line(size * 0.38),
    line(size * 0.52),
    line(size * 0.66)
  );
}

const styles = StyleSheet.create({
  frame: {
    marginRight: 10,
    overflow: "hidden",
    backgroundColor: COLORS.brandMark
  }
});
