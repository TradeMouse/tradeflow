module.exports = {
  name: "Tradeflow",
  slug: "tradeflow",
  version: "0.2.0",
  orientation: "portrait",
  userInterfaceStyle: "light",
  splash: {
    resizeMode: "contain",
    backgroundColor: "#0f172a",
  },
  icon: "./assets/tradeflow-logo-512.png",
  assetBundlePatterns: ["**/*"],
  ios: {
    supportsTablet: true,
    bundleIdentifier: "com.tradeflow.mobile",
    buildNumber: "1",
    infoPlist: {
      NSMicrophoneUsageDescription:
        "Allow Tradeflow to record voice notes for job processing.",
    },
  },
  android: {
    package: "com.package.tradeflow",
    versionCode: 1,
    permissions: [
      "android.permission.RECORD_AUDIO",
      "android.permission.CAMERA",
    ],
    adaptiveIcon: {
      foregroundImage: "./assets/tradeflow-logo-512.png",
      backgroundColor: "#0f172a",
    },
  },
  web: {
    bundler: "metro",
  },
  extra: {
    eas: {
      projectId: "c3e4e82b-ced1-4a96-9d22-7bca4ab11e9e",
    },
  },
  owner: "killerpennywises-organization",
  description: "Tradeflow mobile client foundation (Expo + React Native).",
  sdkVersion: "56.0.0",
  platforms: ["ios", "android", "web"],
};
