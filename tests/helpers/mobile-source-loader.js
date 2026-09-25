import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const mobilePackageJson = path.join(repoRoot, "apps/mobile/package.json");
const defaultSourceRoot = path.join(repoRoot, "apps/mobile/src");

const mobileRequire = createRequire(mobilePackageJson);
const { Module } = mobileRequire("module");
const { transformSync } = mobileRequire("@babel/core");
const babelPresetExpoModule = mobileRequire("babel-preset-expo");
const babelPresetExpo = typeof babelPresetExpoModule === "function"
  ? babelPresetExpoModule
  : babelPresetExpoModule.default;
const transformModulesCommonjsModule = mobileRequire("@babel/plugin-transform-modules-commonjs");
const transformModulesCommonjs = typeof transformModulesCommonjsModule === "function"
  ? transformModulesCommonjsModule
  : transformModulesCommonjsModule.default;

/**
 * Install a Module._extensions[".js"] hook that Babel-transpiles files under
 * sourceRoot (apps/mobile/src by default). Optional transformSource runs before
 * Babel (e.g. rewrite dynamic import() to require for crash-reporting tests).
 *
 * @param {{ sourceRoot?: string, transformSource?: (filename: string, source: string) => string }} [options]
 * @returns {() => void} restore function that reverts Module._extensions[".js"]
 */
export function installMobileSourceTranspiler({
  sourceRoot = defaultSourceRoot,
  transformSource
} = {}) {
  const resolvedSourceRoot = path.resolve(sourceRoot);
  const originalJsExtension = Module._extensions[".js"];

  Module._extensions[".js"] = function transpileMobileSource(module, filename) {
    if (filename.startsWith(resolvedSourceRoot)) {
      let source = fs.readFileSync(filename, "utf8");
      if (typeof transformSource === "function") {
        source = transformSource(filename, source);
      }

      const result = transformSync(source, {
        filename,
        babelrc: false,
        configFile: false,
        presets: [babelPresetExpo],
        plugins: [transformModulesCommonjs]
      });

      module._compile(result?.code || source, filename);
      return;
    }

    return originalJsExtension(module, filename);
  };

  return () => {
    Module._extensions[".js"] = originalJsExtension;
  };
}

/**
 * Install Module._load stubs for the given request → export map.
 *
 * @param {Record<string, unknown>} stubs
 * @returns {() => void} restore function that reverts Module._load
 */
export function installModuleLoadStubs(stubs) {
  const originalModuleLoad = Module._load;

  Module._load = function loadMobileStub(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) {
      return stubs[request];
    }

    return originalModuleLoad.call(this, request, parent, isMain);
  };

  return () => {
    Module._load = originalModuleLoad;
  };
}

/**
 * Convenience: install transpiler (+ optional stubs), require a mobile module,
 * then restore hooks. Prefer explicit install/restore when multiple modules
 * must load under the same hooks.
 *
 * @param {{
 *   modulePath: string,
 *   stubs?: Record<string, unknown>,
 *   transformSource?: (filename: string, source: string) => string,
 *   sourceRoot?: string
 * }} options
 * @returns {unknown}
 */
export function loadMobileModule({
  modulePath,
  stubs,
  transformSource,
  sourceRoot = defaultSourceRoot
}) {
  const restoreTranspiler = installMobileSourceTranspiler({ sourceRoot, transformSource });
  const restoreStubs = stubs ? installModuleLoadStubs(stubs) : () => {};

  try {
    return mobileRequire(modulePath);
  } finally {
    restoreStubs();
    restoreTranspiler();
  }
}

export {
  Module,
  mobileRequire,
  defaultSourceRoot as mobileSourceRoot,
  repoRoot
};
