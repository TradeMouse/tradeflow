import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type ExpoAndroidConfig = {
  package?: string;
  versionCode?: number;
  permissions?: string[];
  adaptiveIcon?: {
    foregroundImage?: string;
    backgroundColor?: string;
  };
};

type ExpoConfig = {
  name?: string;
  slug?: string;
  version?: string;
  orientation?: string;
  userInterfaceStyle?: string;
  splash?: {
    resizeMode?: string;
    backgroundColor?: string;
  };
  icon?: string;
  assetBundlePatterns?: string[];
  plugins?: unknown[];
  ios?: Record<string, unknown>;
  android?: ExpoAndroidConfig;
  web?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  owner?: string;
  description?: string;
  sdkVersion?: string;
  platforms?: string[];
};

function readMobileExpoConfig(): ExpoConfig {
  const repoRoot = path.dirname(fileURLToPath(import.meta.url));
  const mobileAppJsonPath = path.join(repoRoot, "apps", "mobile", "app.json");
  const raw = fs.readFileSync(mobileAppJsonPath, "utf8");
  const parsed = JSON.parse(raw) as { expo?: ExpoConfig };
  const mobileExpo = parsed.expo ?? {};
  const iconPath = "./apps/mobile/assets/tradeflow-icon-512.png";

  return {
    ...mobileExpo,
    icon: iconPath,
    android: {
      ...mobileExpo.android,
      adaptiveIcon: {
        ...(mobileExpo.android?.adaptiveIcon ?? {}),
        foregroundImage: iconPath,
      },
    },
  };
}

export default readMobileExpoConfig();
