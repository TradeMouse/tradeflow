import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const adbBinaryName = isWindows ? 'adb.exe' : 'adb';

const results = [];

function addResult(level, name, detail) {
  results.push({ level, name, detail });
}

function summarizeError(errorText) {
  const lines = String(errorText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return 'Unknown error';
  }

  const explicitError = lines.find((line) => line.startsWith('Error:'));
  return explicitError || lines[0];
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: options.shell || false,
    windowsHide: true,
  });

  if (result.error) {
    return { ok: false, error: summarizeError(result.error.message) };
  }

  if (result.status === 0) {
    return { ok: true, output: (result.stdout || result.stderr || '').trim() };
  }

  return {
    ok: false,
    error: summarizeError(result.stderr || result.stdout || `Exit code ${result.status}`),
  };
}

function normalizeFsPath(value) {
  return path.normalize(value).replaceAll('\\', '/').toLowerCase();
}

function detectNpmCommand() {
  const nodeDir = path.dirname(process.execPath);
  const localNpmCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(localNpmCli)) {
    return { command: process.execPath, args: [localNpmCli, '--version'], source: localNpmCli };
  }

  const localNpmCommand = isWindows ? path.join(nodeDir, 'npm.cmd') : path.join(nodeDir, 'npm');
  if (existsSync(localNpmCommand)) {
    return { command: localNpmCommand, args: ['--version'], source: localNpmCommand };
  }

  return isWindows
    ? { command: 'npm --version', args: [], source: 'shell:npm' }
    : { command: 'npm', args: ['--version'], source: 'PATH:npm' };
}

addResult('PASS', 'Node', `Detected ${process.version}`);

const npmProbe = detectNpmCommand();
const npmNeedsShell = isWindows && (
  npmProbe.command === 'npm --version' ||
  npmProbe.command.toLowerCase().endsWith('.cmd')
);
const npmCheck = npmNeedsShell
  ? runCommand(npmProbe.command, npmProbe.args, { shell: true })
  : runCommand(npmProbe.command, npmProbe.args);
if (npmCheck.ok) {
  addResult('PASS', 'npm', `Detected ${npmCheck.output} (via ${npmProbe.source})`);
} else {
  addResult('FAIL', 'npm', `Not available via ${npmProbe.source}: ${npmCheck.error}`);
}

const androidHome = process.env.ANDROID_HOME?.trim();
const androidSdkRoot = process.env.ANDROID_SDK_ROOT?.trim();
const configuredSdkRoots = [...new Set([androidSdkRoot, androidHome].filter(Boolean))];

addResult(
  androidHome ? 'PASS' : 'WARN',
  'ANDROID_HOME',
  androidHome || 'Not set'
);
addResult(
  androidSdkRoot ? 'PASS' : 'WARN',
  'ANDROID_SDK_ROOT',
  androidSdkRoot || 'Not set'
);

let windowsAndroidMissing = false;
if (!androidHome && !androidSdkRoot) {
  if (isWindows) {
    windowsAndroidMissing = true;
    addResult(
      'FAIL',
      'Android SDK env',
      'Neither ANDROID_HOME nor ANDROID_SDK_ROOT is set on Windows.'
    );
  } else {
    addResult(
      'WARN',
      'Android SDK env',
      'Set ANDROID_HOME or ANDROID_SDK_ROOT for Android runtime checks.'
    );
  }
}

const expectedAdbPaths = configuredSdkRoots.map((sdkRoot) =>
  path.resolve(sdkRoot, 'platform-tools', adbBinaryName)
);
const expectedAdbExistingPaths = expectedAdbPaths.filter((adbPath) => existsSync(adbPath));

if (expectedAdbPaths.length > 0) {
  addResult('PASS', 'adb expected paths', expectedAdbPaths.join(' | '));
}

if (configuredSdkRoots.length > 0 && expectedAdbExistingPaths.length === 0) {
  if (isWindows) {
    windowsAndroidMissing = true;
    addResult(
      'FAIL',
      'adb expected location',
      'Configured SDK env does not contain platform-tools/adb(.exe).'
    );
  } else {
    addResult(
      'WARN',
      'adb expected location',
      'Configured SDK env does not contain platform-tools/adb(.exe).'
    );
  }
}

let resolvedAdbPaths = [];
if (isWindows) {
  const whereCheck = runCommand('where.exe', ['adb']);
  if (whereCheck.ok) {
    resolvedAdbPaths = whereCheck.output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    addResult('PASS', 'adb resolved paths', resolvedAdbPaths.join(' | '));
  } else {
    windowsAndroidMissing = true;
    addResult('FAIL', 'adb resolved paths', `Unable to resolve adb: ${whereCheck.error}`);
  }
}

const adbCommandToUse = expectedAdbExistingPaths[0] || 'adb';
const adbCheck = runCommand(adbCommandToUse, ['version']);
if (adbCheck.ok) {
  const firstLine = adbCheck.output.split(/\r?\n/)[0] || adbCheck.output;
  addResult('PASS', 'adb', `${firstLine} (from ${adbCommandToUse})`);
} else if (isWindows) {
  windowsAndroidMissing = true;
  addResult('FAIL', 'adb', `Unable to execute ${adbCommandToUse}: ${adbCheck.error}`);
} else {
  addResult('WARN', 'adb', `Unable to execute ${adbCommandToUse}: ${adbCheck.error}`);
}

if (isWindows && configuredSdkRoots.length > 0) {
  const normalizedExpectedAdbPaths = new Set(
    expectedAdbExistingPaths.map((adbPath) => normalizeFsPath(adbPath))
  );
  const firstResolvedAdbPath = resolvedAdbPaths[0]
    ? normalizeFsPath(resolvedAdbPaths[0])
    : null;
  const firstResolvedIsTrusted = firstResolvedAdbPath
    ? normalizedExpectedAdbPaths.has(firstResolvedAdbPath)
    : false;

  if (firstResolvedIsTrusted) {
    addResult(
      'PASS',
      'adb path trust',
      'First PATH-resolved adb matches configured SDK platform-tools/adb.exe.'
    );
  } else {
    windowsAndroidMissing = true;
    addResult(
      'FAIL',
      'adb path trust',
      firstResolvedAdbPath
        ? `First PATH-resolved adb is untrusted: ${resolvedAdbPaths[0]}`
        : 'Unable to determine PATH-resolved adb for trust validation.'
    );
  }
}

if (isMac) {
  addResult('PASS', 'iOS runtime', 'macOS detected; ensure Xcode is installed.');
} else {
  addResult(
    'WARN',
    'iOS runtime',
    'iOS runtime checks require macOS + Xcode; skipped on this platform.'
  );
}

for (const result of results) {
  console.log(`[${result.level}] ${result.name}: ${result.detail}`);
}

const hasGenericFailure = results.some((result) => result.level === 'FAIL');

if ((isWindows && windowsAndroidMissing) || hasGenericFailure) {
  process.exitCode = 1;
}
