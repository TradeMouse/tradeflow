param(
  [int]$Port = 8086,
  [string]$AvdName = 'tradeflow_api34',
  [int]$EmulatorTimeoutSeconds = 240,
  [switch]$OfflineFallback,
  [switch]$AutoProvisionAvd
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

function Ensure-DirectoryExists {
  param(
    [string]$PathValue,
    [string]$Label
  )
  if (-not (Test-Path -LiteralPath $PathValue)) {
    New-Item -ItemType Directory -Path $PathValue -Force | Out-Null
  }
  if (-not (Test-Path -LiteralPath $PathValue)) {
    Fail-AndExit "$Label directory could not be created: $PathValue"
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

function Resolve-CmdlineToolExecutable {
  param(
    [string]$CmdlineToolsRoot,
    [string]$ToolName
  )

  $candidateBins = @()
  $latestBin = Join-Path (Join-Path $CmdlineToolsRoot 'latest') 'bin'
  if (Test-Path -LiteralPath $latestBin) {
    $candidateBins += $latestBin
  }

  $otherBins = Get-ChildItem -LiteralPath $CmdlineToolsRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne 'latest' } |
    Sort-Object Name |
    ForEach-Object { Join-Path $_.FullName 'bin' } |
    Where-Object { Test-Path -LiteralPath $_ }
  $candidateBins += $otherBins

  foreach ($binPath in $candidateBins) {
    foreach ($suffix in @('.bat', '.cmd', '.exe', '')) {
      $candidate = Join-Path $binPath "$ToolName$suffix"
      if (Test-Path -LiteralPath $candidate) {
        return $candidate
      }
    }
  }

  return $null
}

function Get-AdbDeviceEntries {
  param([string]$AdbPath)

  $rawLines = @(& $AdbPath 'devices')
  if ($LASTEXITCODE -ne 0) {
    Fail-AndExit "Failed to read adb devices output (exit code: $LASTEXITCODE)"
  }

  $entries = @()
  foreach ($line in ($rawLines | Select-Object -Skip 1)) {
    $trimmed = $line.Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) {
      continue
    }
    if ($trimmed -match '^(\S+)\s+(\S+)$') {
      $entries += [PSCustomObject]@{
        Serial = $matches[1]
        State = $matches[2]
      }
    }
  }

  return $entries
}

function Get-FirstMatchingDeviceSerial {
  param(
    [object[]]$DeviceEntries,
    [scriptblock]$Predicate
  )

  if ($null -eq $DeviceEntries -or $DeviceEntries.Count -eq 0) {
    return $null
  }

  $matched = @($DeviceEntries | Where-Object $Predicate | Select-Object -First 1)
  if ($matched.Count -eq 0 -or $null -eq $matched[0]) {
    return $null
  }

  $candidate = $matched[0]
  if (-not ($candidate.PSObject.Properties.Name -contains 'Serial')) {
    return $null
  }

  $serial = [string]$candidate.Serial
  if ([string]::IsNullOrWhiteSpace($serial)) {
    return $null
  }

  return $serial
}

function Write-AvdRemediationCommands {
  param(
    [string]$AndroidUserHome,
    [string]$AndroidAvdHome,
    [string]$SdkManagerPath,
    [string]$AvdManagerPath,
    [string]$AndroidSdkRoot,
    [string]$PackageName,
    [string]$AvdNameValue
  )

  Write-Host "[INFO] AVD remediation commands:" -ForegroundColor Yellow
  Write-Host "       `$env:ANDROID_USER_HOME='$AndroidUserHome'"
  Write-Host "       `$env:ANDROID_AVD_HOME='$AndroidAvdHome'"
  if ($SdkManagerPath) {
    Write-Host "       & '$SdkManagerPath' '--sdk_root=$AndroidSdkRoot' '--install' '$PackageName'"
  }
  if ($AvdManagerPath) {
    Write-Host "       'no' | & '$AvdManagerPath' 'create' 'avd' '--force' '--name' '$AvdNameValue' '--package' '$PackageName' '--abi' 'google_apis/x86_64'"
  }
  Write-Host "       & '$env:ANDROID_HOME\\emulator\\emulator.exe' '-list-avds'"
}

function Get-ExceptionSummary {
  param([System.Exception]$Exception)

  if ($null -eq $Exception) {
    return 'Unknown error'
  }

  $messages = @()
  $current = $Exception
  while ($null -ne $current) {
    if (-not [string]::IsNullOrWhiteSpace($current.Message)) {
      $messages += $current.Message.Trim()
    }
    $current = $current.InnerException
  }

  if ($messages.Count -eq 0) {
    return 'Unknown error'
  }

  return ($messages | Select-Object -Unique) -join ' | '
}

function Write-ReachabilityDiagnostics {
  param(
    [string]$Endpoint,
    [string]$Classification,
    [string]$Detail
  )

  Write-Host "[FAIL] Expo API reachability gate failed." -ForegroundColor Red
  Write-Host "[FAIL] Classification: $Classification" -ForegroundColor Red
  Write-Host "[FAIL] Endpoint: $Endpoint" -ForegroundColor Red
  Write-Host "[FAIL] Detail: $Detail" -ForegroundColor Red
  Write-Host "[INFO] Proxy/cert diagnostics (non-secret-safe):" -ForegroundColor Yellow
  Write-Host "       netsh winhttp show proxy"
  Write-Host "       Get-ChildItem Env:HTTP_PROXY,Env:HTTPS_PROXY,Env:NO_PROXY,Env:NODE_EXTRA_CA_CERTS"
}

function Invoke-AdbCapture {
  param(
    [string]$AdbPath,
    [string]$Serial,
    [string[]]$Arguments
  )

  $fullArgs = @()
  if (-not [string]::IsNullOrWhiteSpace($Serial)) {
    $fullArgs += '-s'
    $fullArgs += $Serial
  }
  $fullArgs += $Arguments

  $outputLines = @(& $AdbPath @fullArgs 2>&1)
  $exitCode = $LASTEXITCODE
  $outputText = ($outputLines | ForEach-Object { "$_" }) -join "`n"
  return [PSCustomObject]@{
    ExitCode = $exitCode
    OutputText = $outputText.Trim()
  }
}

function Normalize-AdbValue {
  param([string]$Value)

  if ($null -eq $Value) {
    return ''
  }

  return (($Value -replace "`r", '') -replace "`n", '').Trim().ToLowerInvariant()
}

function Write-PackageServiceDiagnostics {
  param(
    [string]$Serial,
    [string]$Classification,
    [string]$Detail,
    [string]$AvdNameValue
  )

  Write-Host "[FAIL] Android package-service readiness gate failed." -ForegroundColor Red
  Write-Host "[FAIL] Classification: $Classification" -ForegroundColor Red
  Write-Host "[FAIL] Device: $Serial" -ForegroundColor Red
  Write-Host "[FAIL] Detail: $Detail" -ForegroundColor Red
  Write-Host "[INFO] Readiness remediation commands:" -ForegroundColor Yellow
  Write-Host "       & '$adbCmd' '-s' '$Serial' 'shell' 'getprop' 'sys.boot_completed'"
  Write-Host "       & '$adbCmd' '-s' '$Serial' 'shell' 'getprop' 'dev.bootcomplete'"
  Write-Host "       & '$adbCmd' '-s' '$Serial' 'shell' 'getprop' 'init.svc.bootanim'"
  Write-Host "       & '$adbCmd' '-s' '$Serial' 'shell' 'service' 'list' | findstr /i package"
  Write-Host "       & '$adbCmd' '-s' '$Serial' 'shell' 'cmd' 'package' 'list' 'packages' '--user' '0'"
  Write-Host "       & '$adbCmd' '-s' '$Serial' 'emu' 'kill'"
  Write-Host "       & '$emulatorCmd' '-avd' '$AvdNameValue' '-no-snapshot-load'"
}

function Wait-ForPackageServiceReady {
  param(
    [string]$AdbPath,
    [string]$Serial,
    [int]$TimeoutSeconds = 180,
    [int]$PollIntervalSeconds = 5
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $lastDetail = 'Package service readiness probes have not succeeded yet.'

  while ((Get-Date) -lt $deadline) {
    $waitProbe = Invoke-AdbCapture -AdbPath $AdbPath -Serial $Serial -Arguments @('wait-for-device')
    if ($waitProbe.ExitCode -ne 0) {
      $lastDetail = "adb wait-for-device failed (exit code $($waitProbe.ExitCode))."
      Start-Sleep -Seconds $PollIntervalSeconds
      continue
    }

    $sysBootProbe = Invoke-AdbCapture -AdbPath $AdbPath -Serial $Serial -Arguments @('shell', 'getprop', 'sys.boot_completed')
    $devBootProbe = Invoke-AdbCapture -AdbPath $AdbPath -Serial $Serial -Arguments @('shell', 'getprop', 'dev.bootcomplete')
    $bootAnimProbe = Invoke-AdbCapture -AdbPath $AdbPath -Serial $Serial -Arguments @('shell', 'getprop', 'init.svc.bootanim')

    if ($sysBootProbe.ExitCode -ne 0 -or $devBootProbe.ExitCode -ne 0 -or $bootAnimProbe.ExitCode -ne 0) {
      $lastDetail = "Boot property probes failed (sys:$($sysBootProbe.ExitCode), dev:$($devBootProbe.ExitCode), bootanim:$($bootAnimProbe.ExitCode))."
      Start-Sleep -Seconds $PollIntervalSeconds
      continue
    }

    $sysBoot = Normalize-AdbValue -Value $sysBootProbe.OutputText
    $devBoot = Normalize-AdbValue -Value $devBootProbe.OutputText
    $bootAnim = Normalize-AdbValue -Value $bootAnimProbe.OutputText
    if ($sysBoot -ne '1' -or $devBoot -ne '1' -or $bootAnim -ne 'stopped') {
      $lastDetail = "Boot properties not ready (sys.boot_completed='$sysBoot', dev.bootcomplete='$devBoot', init.svc.bootanim='$bootAnim')."
      Start-Sleep -Seconds $PollIntervalSeconds
      continue
    }

    $serviceListProbe = Invoke-AdbCapture -AdbPath $AdbPath -Serial $Serial -Arguments @('shell', 'service', 'list')
    if ($serviceListProbe.ExitCode -ne 0) {
      $lastDetail = "service list probe failed (exit code $($serviceListProbe.ExitCode))."
      Start-Sleep -Seconds $PollIntervalSeconds
      continue
    }

    $serviceList = $serviceListProbe.OutputText
    if ($serviceList -notmatch '(?im)\bpackage:\s') {
      $lastDetail = "Package service is not visible in service list output yet."
      Start-Sleep -Seconds $PollIntervalSeconds
      continue
    }

    $packageListProbe = Invoke-AdbCapture -AdbPath $AdbPath -Serial $Serial -Arguments @('shell', 'cmd', 'package', 'list', 'packages', '--user', '0')
    if ($packageListProbe.ExitCode -ne 0) {
      $lastDetail = "cmd package list packages --user 0 failed (exit code $($packageListProbe.ExitCode))."
      Start-Sleep -Seconds $PollIntervalSeconds
      continue
    }

    return @{
      Success = $true
      Detail = "Boot properties and package service probes passed for device '$Serial'."
    }
  }

  return @{
    Success = $false
    Classification = 'PACKAGE_SERVICE_NOT_READY'
    Detail = "$lastDetail Timed out after $TimeoutSeconds second(s)."
  }
}

function Test-TcpPort {
  param(
    [string]$HostName,
    [int]$PortNumber,
    [int]$TimeoutSeconds
  )

  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $asyncResult = $client.BeginConnect($HostName, $PortNumber, $null, $null)
    $connectedInTime = $asyncResult.AsyncWaitHandle.WaitOne([TimeSpan]::FromSeconds($TimeoutSeconds))
    if (-not $connectedInTime) {
      return @{
        Success = $false
        Detail = "Timed out connecting to ${HostName}:$PortNumber within $TimeoutSeconds second(s)."
      }
    }

    $client.EndConnect($asyncResult)
    if (-not $client.Connected) {
      return @{
        Success = $false
        Detail = "Connection attempt to ${HostName}:$PortNumber completed without an active socket."
      }
    }

    return @{
      Success = $true
      Detail = "Connected to ${HostName}:$PortNumber."
    }
  }
  catch {
    return @{
      Success = $false
      Detail = Get-ExceptionSummary -Exception $_.Exception
    }
  }
  finally {
    $client.Dispose()
  }
}

function Test-ExpoApiReachability {
  param(
    [string]$Endpoint,
    [int]$TimeoutSeconds = 15
  )

  $uri = $null
  try {
    $uri = [System.Uri]$Endpoint
  }
  catch {
    return @{
      Success = $false
      Classification = 'HTTP_FETCH_FAILURE'
      Detail = "Invalid endpoint URI: $Endpoint"
    }
  }

  $hostName = $uri.DnsSafeHost
  try {
    $resolvedAddresses = [System.Net.Dns]::GetHostAddresses($hostName) | Where-Object {
      $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -or
      $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetworkV6
    }

    if ($null -eq $resolvedAddresses -or $resolvedAddresses.Count -eq 0) {
      return @{
        Success = $false
        Classification = 'DNS_RESOLVE_FAILURE'
        Detail = "DNS resolved no usable A/AAAA records for $hostName."
      }
    }
  }
  catch {
    return @{
      Success = $false
      Classification = 'DNS_RESOLVE_FAILURE'
      Detail = Get-ExceptionSummary -Exception $_.Exception
    }
  }

  $tcpResult = Test-TcpPort -HostName $hostName -PortNumber 443 -TimeoutSeconds $TimeoutSeconds
  if (-not $tcpResult.Success) {
    return @{
      Success = $false
      Classification = 'TCP_443_FAILURE'
      Detail = $tcpResult.Detail
    }
  }

  try {
    $response = Invoke-WebRequest -Uri $Endpoint -Method Get -UseBasicParsing -TimeoutSec $TimeoutSeconds -ErrorAction Stop
    $statusCode = [int]$response.StatusCode
    if ($statusCode -lt 200 -or $statusCode -ge 300) {
      return @{
        Success = $false
        Classification = 'HTTP_NON_2XX'
        Detail = "Received HTTP status code $statusCode."
      }
    }

    return @{
      Success = $true
      Classification = 'PASS'
      Detail = "HTTP $statusCode from $Endpoint."
    }
  }
  catch [System.Net.WebException] {
    $webException = $_.Exception
    if ($null -ne $webException.Response -and $webException.Response -is [System.Net.HttpWebResponse]) {
      $status = [int]$webException.Response.StatusCode
      return @{
        Success = $false
        Classification = 'HTTP_NON_2XX'
        Detail = "Received HTTP status code $status."
      }
    }

    if ($webException.Status -eq [System.Net.WebExceptionStatus]::Timeout) {
      return @{
        Success = $false
        Classification = 'HTTP_TIMEOUT'
        Detail = Get-ExceptionSummary -Exception $webException
      }
    }

    if (
      $webException.Status -eq [System.Net.WebExceptionStatus]::SecureChannelFailure -or
      $webException.Status -eq [System.Net.WebExceptionStatus]::TrustFailure
    ) {
      return @{
        Success = $false
        Classification = 'TLS_FETCH_FAILURE'
        Detail = Get-ExceptionSummary -Exception $webException
      }
    }

    return @{
      Success = $false
      Classification = 'HTTP_FETCH_FAILURE'
      Detail = "$($webException.Status): $(Get-ExceptionSummary -Exception $webException)"
    }
  }
  catch {
    $summary = Get-ExceptionSummary -Exception $_.Exception
    if ($summary -match 'TLS|SSL|certificate|secure channel') {
      return @{
        Success = $false
        Classification = 'TLS_FETCH_FAILURE'
        Detail = $summary
      }
    }

    if ($summary -match 'timed out|timeout') {
      return @{
        Success = $false
        Classification = 'HTTP_TIMEOUT'
        Detail = $summary
      }
    }

    return @{
      Success = $false
      Classification = 'HTTP_FETCH_FAILURE'
      Detail = $summary
    }
  }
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
$requiredSystemImagePackage = 'system-images;android-34;google_apis;x86_64'
$requiredSystemImagePath = Join-Path $androidSdkRoot 'system-images\android-34\google_apis\x86_64'
$repoAndroidUserHome = Join-Path $repoRoot '.android'
$repoAndroidAvdHome = Join-Path $repoAndroidUserHome 'avd'
$packageServiceTimeoutSeconds = 180

Write-Stage "Stage 1/6: Configure local runtime paths"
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
if ([string]::IsNullOrWhiteSpace($env:ANDROID_USER_HOME)) {
  $env:ANDROID_USER_HOME = $repoAndroidUserHome
}
if ([string]::IsNullOrWhiteSpace($env:ANDROID_AVD_HOME)) {
  $env:ANDROID_AVD_HOME = $repoAndroidAvdHome
}

Add-PathSegment -Segment $nodeRoot
Add-PathSegment -Segment $javaBin
Add-PathSegment -Segment $platformTools
Add-PathSegment -Segment $emulatorDir
$latestCmdlineToolsBin = Join-Path (Join-Path $cmdlineToolsDir 'latest') 'bin'
if (Test-Path -LiteralPath $latestCmdlineToolsBin) {
  Add-PathSegment -Segment $latestCmdlineToolsBin
}
Ensure-DirectoryExists -PathValue $env:ANDROID_USER_HOME -Label 'ANDROID_USER_HOME'
Ensure-DirectoryExists -PathValue $env:ANDROID_AVD_HOME -Label 'ANDROID_AVD_HOME'

Write-Host "[PASS] Node root: $nodeRoot"
Write-Host "[PASS] JAVA_HOME: $env:JAVA_HOME"
Write-Host "[PASS] ANDROID_SDK_ROOT: $env:ANDROID_SDK_ROOT"
Write-Host "[PASS] ANDROID_USER_HOME: $env:ANDROID_USER_HOME"
Write-Host "[PASS] ANDROID_AVD_HOME: $env:ANDROID_AVD_HOME"

Write-Stage "Stage 2/6: Run runtime preflight"
Push-Location $repoRoot
try {
  Invoke-Checked -Label 'runtime preflight' -Command {
    & $npmCmd '--prefix' 'apps/mobile' 'run' 'runtime:preflight'
  } -FailureReason 'Runtime preflight failed. Resolve preflight FAIL entries before launching Android'

  Write-Stage "Stage 3/6: Ensure emulator readiness"
  Invoke-Checked -Label 'adb start-server' -Command {
    & $adbCmd 'start-server'
  } -FailureReason 'Failed to start adb server'

  $initialDevices = Get-AdbDeviceEntries -AdbPath $adbCmd
  $physicalReadyDevice = Get-FirstMatchingDeviceSerial -DeviceEntries $initialDevices -Predicate {
    $_.State -eq 'device' -and $_.Serial -notmatch '^emulator-'
  }
  $runningEmulator = Get-FirstMatchingDeviceSerial -DeviceEntries $initialDevices -Predicate {
    $_.State -eq 'device' -and $_.Serial -match '^emulator-\d+$'
  }

  $readyDevice = $null
  $usingPhysicalDevice = $false

  if ($physicalReadyDevice) {
    $usingPhysicalDevice = $true
    $readyDevice = $physicalReadyDevice
    Write-Host "[PASS] Physical Android device detected: $readyDevice" -ForegroundColor Green
    Write-Host "[PASS] Skipping AVD branch because a physical device is already ready." -ForegroundColor Green
  } else {
    $avdNames = @(& $emulatorCmd '-list-avds')
    if ($LASTEXITCODE -ne 0) {
      Fail-AndExit "Unable to query available AVDs from emulator tool (exit code: $LASTEXITCODE)"
    }

    if ($avdNames -notcontains $AvdName) {
      if (-not $AutoProvisionAvd.IsPresent) {
        Write-Host "[FAIL] Requested AVD '$AvdName' was not found." -ForegroundColor Red
        if ($avdNames.Count -gt 0) {
          Write-Host "[INFO] Available AVDs: $($avdNames -join ', ')" -ForegroundColor Yellow
        } else {
          Write-Host "[INFO] No AVDs are currently visible to emulator -list-avds." -ForegroundColor Yellow
        }
        Write-AvdRemediationCommands -AndroidUserHome $env:ANDROID_USER_HOME -AndroidAvdHome $env:ANDROID_AVD_HOME -SdkManagerPath (Resolve-CmdlineToolExecutable -CmdlineToolsRoot $cmdlineToolsDir -ToolName 'sdkmanager') -AvdManagerPath (Resolve-CmdlineToolExecutable -CmdlineToolsRoot $cmdlineToolsDir -ToolName 'avdmanager') -AndroidSdkRoot $androidSdkRoot -PackageName $requiredSystemImagePackage -AvdNameValue $AvdName
        Fail-AndExit "Missing AVD '$AvdName'. Re-run with -AutoProvisionAvd to auto-create it."
      }

      $sdkManagerCmd = Resolve-CmdlineToolExecutable -CmdlineToolsRoot $cmdlineToolsDir -ToolName 'sdkmanager'
      $avdManagerCmd = Resolve-CmdlineToolExecutable -CmdlineToolsRoot $cmdlineToolsDir -ToolName 'avdmanager'
      if ([string]::IsNullOrWhiteSpace($sdkManagerCmd) -or [string]::IsNullOrWhiteSpace($avdManagerCmd)) {
        Write-AvdRemediationCommands -AndroidUserHome $env:ANDROID_USER_HOME -AndroidAvdHome $env:ANDROID_AVD_HOME -SdkManagerPath $sdkManagerCmd -AvdManagerPath $avdManagerCmd -AndroidSdkRoot $androidSdkRoot -PackageName $requiredSystemImagePackage -AvdNameValue $AvdName
        Fail-AndExit "Auto-provision requested but sdkmanager/avdmanager was not found under $cmdlineToolsDir"
      }

      if (-not (Test-Path -LiteralPath $requiredSystemImagePath)) {
        Invoke-Checked -Label "install $requiredSystemImagePackage" -Command {
          & $sdkManagerCmd "--sdk_root=$androidSdkRoot" '--install' $requiredSystemImagePackage
        } -FailureReason "Failed to install required Android system image package"
      } else {
        Write-Host "[PASS] Required system image already present: $requiredSystemImagePath" -ForegroundColor Green
      }

      Write-Host "[RUN] Auto-provisioning missing AVD '$AvdName'" -ForegroundColor Yellow
      'no' | & $avdManagerCmd 'create' 'avd' '--force' '--name' $AvdName '--package' $requiredSystemImagePackage '--abi' 'google_apis/x86_64'
      if ($LASTEXITCODE -ne 0) {
        Write-AvdRemediationCommands -AndroidUserHome $env:ANDROID_USER_HOME -AndroidAvdHome $env:ANDROID_AVD_HOME -SdkManagerPath $sdkManagerCmd -AvdManagerPath $avdManagerCmd -AndroidSdkRoot $androidSdkRoot -PackageName $requiredSystemImagePackage -AvdNameValue $AvdName
        Fail-AndExit "Auto-provisioning AVD '$AvdName' failed (exit code: $LASTEXITCODE)"
      }

      $avdNames = @(& $emulatorCmd '-list-avds')
      if ($LASTEXITCODE -ne 0 -or $avdNames -notcontains $AvdName) {
        Write-AvdRemediationCommands -AndroidUserHome $env:ANDROID_USER_HOME -AndroidAvdHome $env:ANDROID_AVD_HOME -SdkManagerPath $sdkManagerCmd -AvdManagerPath $avdManagerCmd -AndroidSdkRoot $androidSdkRoot -PackageName $requiredSystemImagePackage -AvdNameValue $AvdName
        Fail-AndExit "AVD '$AvdName' still not visible after auto-provision."
      }
      Write-Host "[PASS] Auto-provisioned AVD '$AvdName'" -ForegroundColor Green
    }

    if (-not $runningEmulator) {
      Write-Host "[RUN] Starting AVD '$AvdName' in background" -ForegroundColor Yellow
      Start-Process -FilePath $emulatorCmd -ArgumentList @('-avd', $AvdName) -WindowStyle Hidden | Out-Null
    } else {
      Write-Host "[PASS] Reusing running emulator: $runningEmulator" -ForegroundColor Green
    }

    $deadline = (Get-Date).AddSeconds($EmulatorTimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
      $statusEntries = Get-AdbDeviceEntries -AdbPath $adbCmd
      $emulatorReady = Get-FirstMatchingDeviceSerial -DeviceEntries $statusEntries -Predicate {
        $_.State -eq 'device' -and $_.Serial -match '^emulator-\d+$'
      }

      if ($emulatorReady) {
        $readyDevice = $emulatorReady
        break
      }

      Start-Sleep -Seconds 5
    }

    if (-not $readyDevice) {
      Write-AvdRemediationCommands -AndroidUserHome $env:ANDROID_USER_HOME -AndroidAvdHome $env:ANDROID_AVD_HOME -SdkManagerPath (Resolve-CmdlineToolExecutable -CmdlineToolsRoot $cmdlineToolsDir -ToolName 'sdkmanager') -AvdManagerPath (Resolve-CmdlineToolExecutable -CmdlineToolsRoot $cmdlineToolsDir -ToolName 'avdmanager') -AndroidSdkRoot $androidSdkRoot -PackageName $requiredSystemImagePackage -AvdNameValue $AvdName
      Fail-AndExit "Timed out waiting for emulator readiness after $EmulatorTimeoutSeconds seconds"
    }
  }

  if ($usingPhysicalDevice) {
    Write-Host "[PASS] Android device ready: $readyDevice (physical)" -ForegroundColor Green
  } else {
    Write-Host "[PASS] Emulator ready: $readyDevice" -ForegroundColor Green
  }

  Write-Stage "Stage 4/6: Validate Expo API reachability"
  $expoEndpoint = 'https://api.expo.dev/v2/sdks/51.0.0/native-modules'
  $reachability = Test-ExpoApiReachability -Endpoint $expoEndpoint -TimeoutSeconds 15
  $launchOffline = $false

  if ($reachability.Success) {
    Write-Host "[PASS] Expo API reachability: $($reachability.Detail)" -ForegroundColor Green
  } else {
    Write-ReachabilityDiagnostics -Endpoint $expoEndpoint -Classification $reachability.Classification -Detail $reachability.Detail
    if ($OfflineFallback.IsPresent) {
      $launchOffline = $true
      Write-Host "[WARN] Offline fallback enabled; continuing with Expo --offline." -ForegroundColor Yellow
    } else {
      Fail-AndExit "Expo API reachability gate failed. Re-run with -OfflineFallback to continue using Expo offline mode."
    }
  }

  Write-Stage "Stage 5/6: Validate package service readiness"
  $packageReadiness = Wait-ForPackageServiceReady -AdbPath $adbCmd -Serial $readyDevice -TimeoutSeconds $packageServiceTimeoutSeconds -PollIntervalSeconds 5
  if (-not $packageReadiness.Success) {
    Write-PackageServiceDiagnostics -Serial $readyDevice -Classification $packageReadiness.Classification -Detail $packageReadiness.Detail -AvdNameValue $AvdName
    Fail-AndExit "$($packageReadiness.Classification): $($packageReadiness.Detail)"
  }
  Write-Host "[PASS] Package service readiness: $($packageReadiness.Detail)" -ForegroundColor Green

  Write-Stage "Stage 6/6: Launch Expo Android"
  if ($launchOffline) {
    Invoke-Checked -Label "expo android launch offline (port $Port)" -Command {
      & $npmCmd '--prefix' 'apps/mobile' 'run' 'android' '--' '--offline' '--port' "$Port"
    } -FailureReason "Expo Android launch failed"
  } else {
    Invoke-Checked -Label "expo android launch (port $Port)" -Command {
      & $npmCmd '--prefix' 'apps/mobile' 'run' 'android' '--' '--port' "$Port"
    } -FailureReason "Expo Android launch failed"
  }
}
finally {
  Pop-Location
}
