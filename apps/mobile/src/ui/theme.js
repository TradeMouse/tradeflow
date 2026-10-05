/**
 * Tradeflow design tokens — Blueprint Forge (light-only v1).
 * Keep values mirrored with apps/web/src/public-tokens.css.
 */

export const COLORS = Object.freeze({
  wash: "#E9EEF4",
  ink: "#152033",
  muted: "#5B6B7C",
  line: "#D5DDE6",
  panel: "#FFFFFF",
  sidebar: "#121A26",
  sidebarText: "#F4F7FB",
  brandMark: "#1F5C8B",
  brandSignal: "#C56A27",
  accent: "#1F5C8B",
  accentDark: "#163F5F",
  accentWash: "#DDE8F2",
  goodText: "#1F7A4C",
  goodBg: "rgba(31, 122, 76, 0.12)",
  warnText: "#8A4B12",
  warnBg: "rgba(197, 106, 39, 0.14)",
  warningText: "#8A4B12",
  warningBg: "rgba(197, 106, 39, 0.14)",
  danger: "#B42318",
  dangerBg: "rgba(180, 35, 24, 0.12)",
  brandCopyOnDark: "#A8B4C4"
});

export const SPACING = Object.freeze({
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48
});

export const RADIUS = Object.freeze({
  tight: 4,
  default: 8,
  soft: 12
});

export const TYPE = Object.freeze({
  /** Mobile stays platform-native; sizes only. */
  title: 22,
  heading: 18,
  body: 16,
  caption: 13,
  label: 12
});

/** Intentional motion trio — durations/easing for record, stepper, approve. */
export const MOTION = Object.freeze({
  recordPulse: Object.freeze({
    durationMs: 900,
    easing: "ease-in-out",
    scaleFrom: 1,
    scaleTo: 1.06
  }),
  stepper: Object.freeze({
    durationMs: 220,
    easing: "ease-out"
  }),
  approveSuccess: Object.freeze({
    durationMs: 420,
    easing: "ease-out"
  })
});

export const BRAND = Object.freeze({
  name: "tradeflow",
  direction: "Blueprint Forge",
  /** Paths relative to apps/mobile for Metro bundling (see brand-mark.js). */
  markPath: "../../assets/brand/tradeflow-mark-128.png",
  wordmarkOnDarkPath: "../../assets/brand/tradeflow-wordmark-on-dark.png"
});

export const theme = Object.freeze({
  colors: COLORS,
  spacing: SPACING,
  radius: RADIUS,
  type: TYPE,
  motion: MOTION,
  brand: BRAND,
  colorScheme: "light"
});

export default theme;
