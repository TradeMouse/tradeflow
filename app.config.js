import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function readMobileExpoConfig() {
  const repoRoot = path.dirname(fileURLToPath(import.meta.url));
  const mobileAppJsonPath = path.join(repoRoot, "apps", "mobile", "app.json");

  const raw = fs.readFileSync(mobileAppJsonPath, "utf8");
  const parsed = JSON.parse(raw);
  return parsed.expo ?? {};
}

export default readMobileExpoConfig();
