param(
  [string]$Profile = "internal",
  [switch]$NoLatest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Fail-AndExit {
  param([string]$Message, [int]$ExitCode = 1)
  Write-Host "[FAIL] $Message" -ForegroundColor Red
  exit $ExitCode
}

function Resolve-EnvVar {
  param([string]$Name)
  $processValue = [Environment]::GetEnvironmentVariable($Name, "Process")
  if (-not [string]::IsNullOrWhiteSpace($processValue)) {
    return $processValue
  }

  $userValue = [Environment]::GetEnvironmentVariable($Name, "User")
  if (-not [string]::IsNullOrWhiteSpace($userValue)) {
    return $userValue
  }

  return ""
}

function Normalize-ServiceAccountJson {
  param([string]$RawValue)
  if ([string]::IsNullOrWhiteSpace($RawValue)) {
    return ""
  }

  $trimmed = $RawValue.Trim()

  # Allow either inline JSON or escaped JSON payload.
  if ($trimmed.StartsWith("{")) {
    try {
      $null = $trimmed | ConvertFrom-Json -ErrorAction Stop
      return $trimmed
    } catch {
      Fail-AndExit "GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON is not valid JSON."
    }
  }

  # Handle a quoted/escaped JSON string payload.
  try {
    $unescaped = [System.Text.RegularExpressions.Regex]::Unescape($trimmed)
    if ($unescaped.StartsWith("{")) {
      $null = $unescaped | ConvertFrom-Json -ErrorAction Stop
      return $unescaped
    }
  } catch {
  }

  Fail-AndExit "GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON format is unsupported. Provide raw JSON content."
  return ""
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$mobileRoot = Resolve-Path (Join-Path $scriptDir "..")
$repoRoot = Resolve-Path (Join-Path $mobileRoot "..\..")

$expoToken = Resolve-EnvVar -Name "EXPO_TOKEN"
if ([string]::IsNullOrWhiteSpace($expoToken)) {
  Fail-AndExit "EXPO_TOKEN is missing. Set it in process env or user env before running submit."
}

$serviceAccountRaw = Resolve-EnvVar -Name "GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON"
if ([string]::IsNullOrWhiteSpace($serviceAccountRaw)) {
  Fail-AndExit "GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON is missing. Set it in process env or user env before running submit."
}

$serviceAccountJson = Normalize-ServiceAccountJson -RawValue $serviceAccountRaw

$localNpx = Join-Path $repoRoot "tools\node-v24.15.0\npx.cmd"
$npxCmd = if (Test-Path -LiteralPath $localNpx) { $localNpx } else { "npx" }

$tempKeyPath = Join-Path ([System.IO.Path]::GetTempPath()) ("tradeflow-play-service-account-{0}.json" -f ([System.Guid]::NewGuid().ToString("N")))
$submitArgs = @(
  "eas-cli",
  "submit",
  "--platform",
  "android",
  "--profile",
  $Profile,
  "--non-interactive",
  "--key",
  $tempKeyPath
)

if (-not $NoLatest.IsPresent) {
  $submitArgs += "--latest"
}

Push-Location $mobileRoot
try {
  [System.IO.File]::WriteAllText($tempKeyPath, $serviceAccountJson, [System.Text.Encoding]::UTF8)
  Write-Host "[PASS] Prepared temporary Play service account key file." -ForegroundColor Green

  [Environment]::SetEnvironmentVariable("EXPO_TOKEN", $expoToken, "Process")
  if ([string]::IsNullOrWhiteSpace($env:NODE_OPTIONS)) {
    $env:NODE_OPTIONS = "--dns-result-order=ipv4first"
  } elseif ($env:NODE_OPTIONS -notmatch [Regex]::Escape("--dns-result-order=ipv4first")) {
    $env:NODE_OPTIONS = "$env:NODE_OPTIONS --dns-result-order=ipv4first"
  }

  Write-Host "[RUN] EAS submit android profile '$Profile' (non-interactive)." -ForegroundColor Yellow
  & $npxCmd @submitArgs
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    Fail-AndExit "EAS submit failed (exit code: $exitCode)."
  }

  Write-Host "[PASS] EAS submit completed." -ForegroundColor Green
} finally {
  if (Test-Path -LiteralPath $tempKeyPath) {
    Remove-Item -LiteralPath $tempKeyPath -Force -ErrorAction SilentlyContinue
  }
  Pop-Location
}
