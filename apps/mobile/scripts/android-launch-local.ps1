param(
  [int]$Port = 8086,
  [string]$AvdName = 'tradeflow_api34',
  [int]$EmulatorTimeoutSeconds = 240
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Stage {
  param([string]$Message)
  Write-Host ""
  Write-Host "=== $Message ===" -ForegroundColor Cyan
}

function Fail-AndExit {
  param(
    [string]$Reason,
    [int]$ExitCode = 1
  )
  Write-Host "[FAIL] $Reason" -ForegroundColor Red
  exit $ExitCode
}

function Ensure-PathExists {
  param(
    [string]$PathValue,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $PathValue)) {
    Fail-AndExit "$Label not found at: $PathValue"
  }
}

function Add-PathSegment {
  param([string]$Segment)
  if ([string]::IsNullOrWhiteSpace($Segment)) {
    return
  }

  $parts = @($env:Path -split ';' | Where-Object { $_ -and $_.Trim().Length -gt 0 })
  if ($parts -notcontains $Segment) {
    $env:Path = "$Segment;$env:Path"
  }
}

function Invoke-Checked {
  param(
    [string]$Label,
    [scriptblock]$Command,
    [string]$FailureReason
  )

  Write-Host "[RUN] $Label" -ForegroundColor Yellow
  & $Command
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    Fail-AndExit "$FailureReason (exit code: $exitCode)"
  }
  Write-Host "[PASS] $Label" -ForegroundColor Green
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$mobileDir = Split-Path -Parent $scriptDir
$appsDir = Split-Path -Parent $mobileDir
$repoRoot = Split-Path -Parent $appsDir
$toolsDir = Join-Path $repoRoot 'tools'

$nodeRoot = Join-Path $toolsDir 'node-v24.15.0'
$nodeCmd = Join-Path $nodeRoot 'node.exe'
$npmCmd = Join-Path $nodeRoot 'npm.cmd'

$javaHome = Join-Path (Join-Path $toolsDir 'jdk-21') 'jdk-21.0.11+10'
$javaBin = Join-Path $javaHome 'bin'

$androidSdkRoot = Join-Path $toolsDir 'android-sdk'
$platformTools = Join-Path $androidSdkRoot 'platform-tools'
$emulatorDir = Join-Path $androidSdkRoot 'emulator'
$cmdlineToolsDir = Join-Path $androidSdkRoot 'cmdline-tools'
$adbCmd = Join-Path $platformTools 'adb.exe'
$emulatorCmd = Join-Path $emulatorDir 'emulator.exe'

Write-Stage "Stage 1/4: Configure local runtime paths"
Ensure-PathExists -PathValue $repoRoot -Label 'Repository root'
Ensure-PathExists -PathValue $nodeCmd -Label 'Local Node executable'
Ensure-PathExists -PathValue $npmCmd -Label 'Local npm executable'
Ensure-PathExists -PathValue $javaHome -Label 'Local JDK home'
Ensure-PathExists -PathValue $adbCmd -Label 'Android adb executable'
Ensure-PathExists -PathValue $emulatorCmd -Label 'Android emulator executable'
Ensure-PathExists -PathValue $cmdlineToolsDir -Label 'Android cmdline-tools directory'

$env:ANDROID_HOME = $androidSdkRoot
$env:ANDROID_SDK_ROOT = $androidSdkRoot
$env:JAVA_HOME = $javaHome

Add-PathSegment -Segment $nodeRoot
Add-PathSegment -Segment $javaBin
Add-PathSegment -Segment $platformTools
Add-PathSegment -Segment $emulatorDir
$latestCmdlineToolsBin = Join-Path (Join-Path $cmdlineToolsDir 'latest') 'bin'
if (Test-Path -LiteralPath $latestCmdlineToolsBin) {
  Add-PathSegment -Segment $latestCmdlineToolsBin
}

Write-Host "[PASS] Node root: $nodeRoot"
Write-Host "[PASS] JAVA_HOME: $env:JAVA_HOME"
Write-Host "[PASS] ANDROID_SDK_ROOT: $env:ANDROID_SDK_ROOT"

Write-Stage "Stage 2/4: Run runtime preflight"
Push-Location $repoRoot
try {
  Invoke-Checked -Label 'runtime preflight' -Command {
    & $npmCmd '--prefix' 'apps/mobile' 'run' 'runtime:preflight'
  } -FailureReason 'Runtime preflight failed. Resolve preflight FAIL entries before launching Android'

  Write-Stage "Stage 3/4: Ensure emulator readiness"
  Invoke-Checked -Label 'adb start-server' -Command {
    & $adbCmd 'start-server'
  } -FailureReason 'Failed to start adb server'

  $runningEmulator = $null
  $deviceLines = @(& $adbCmd 'devices') | Select-Object -Skip 1
  foreach ($line in $deviceLines) {
    if ($line -match '^(emulator-\d+)\s+device$') {
      $runningEmulator = $matches[1]
      break
    }
  }

  if (-not $runningEmulator) {
    $avdNames = @(& $emulatorCmd '-list-avds')
    if ($LASTEXITCODE -ne 0) {
      Fail-AndExit "Unable to query available AVDs from emulator tool (exit code: $LASTEXITCODE)"
    }
    if ($avdNames -notcontains $AvdName) {
      Fail-AndExit "Requested AVD '$AvdName' was not found. Available: $($avdNames -join ', ')"
    }

    Write-Host "[RUN] Starting AVD '$AvdName' in background" -ForegroundColor Yellow
    Start-Process -FilePath $emulatorCmd -ArgumentList @('-avd', $AvdName) -WindowStyle Hidden | Out-Null
  } else {
    Write-Host "[PASS] Reusing running emulator: $runningEmulator" -ForegroundColor Green
  }

  $deadline = (Get-Date).AddSeconds($EmulatorTimeoutSeconds)
  $readyDevice = $null
  while ((Get-Date) -lt $deadline) {
    $statusLines = @(& $adbCmd 'devices') | Select-Object -Skip 1
    foreach ($statusLine in $statusLines) {
      if ($statusLine -match '^(emulator-\d+)\s+device$') {
        $readyDevice = $matches[1]
        break
      }
    }

    if ($readyDevice) {
      break
    }

    Start-Sleep -Seconds 5
  }

  if (-not $readyDevice) {
    Fail-AndExit "Timed out waiting for emulator readiness after $EmulatorTimeoutSeconds seconds"
  }

  Write-Host "[PASS] Emulator ready: $readyDevice" -ForegroundColor Green

  Write-Stage "Stage 4/4: Launch Expo Android"
  Invoke-Checked -Label "expo android launch (port $Port)" -Command {
    & $npmCmd '--prefix' 'apps/mobile' 'run' 'android' '--' '--port' "$Port"
  } -FailureReason "Expo Android launch failed"
}
finally {
  Pop-Location
}
