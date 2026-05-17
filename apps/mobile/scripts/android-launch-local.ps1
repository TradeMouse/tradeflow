param(
  [int]$Port = 8086,
  [string]$AvdName = 'tradeflow_api34',
  [int]$EmulatorTimeoutSeconds = 240,
  [switch]$OfflineFallback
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

Write-Stage "Stage 1/5: Configure local runtime paths"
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

Write-Stage "Stage 2/5: Run runtime preflight"
Push-Location $repoRoot
try {
  Invoke-Checked -Label 'runtime preflight' -Command {
    & $npmCmd '--prefix' 'apps/mobile' 'run' 'runtime:preflight'
  } -FailureReason 'Runtime preflight failed. Resolve preflight FAIL entries before launching Android'

  Write-Stage "Stage 3/5: Ensure emulator readiness"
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

  Write-Stage "Stage 4/5: Validate Expo API reachability"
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

  Write-Stage "Stage 5/5: Launch Expo Android"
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
