param(
  [string]$EnvFile = ".env",
  [int]$Port = 0,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendRoot = Resolve-Path (Join-Path $scriptDir "..")

Push-Location $backendRoot
try {
  $resolvedEnvFile = if ([System.IO.Path]::IsPathRooted($EnvFile)) {
    $EnvFile
  } else {
    Join-Path $backendRoot $EnvFile
  }

  if ($Port -le 0 -and (Test-Path -LiteralPath $resolvedEnvFile)) {
    Get-Content -LiteralPath $resolvedEnvFile | ForEach-Object {
      $line = $_.Trim()
      if (-not $line -or $line.StartsWith("#")) {
        return
      }

      $match = [Regex]::Match($line, "^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$")
      if (-not $match.Success) {
        return
      }

      $name = $match.Groups[1].Value
      $value = $match.Groups[2].Value.Trim()
      if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
        $value = $value.Substring(1, $value.Length - 2)
      }

      [Environment]::SetEnvironmentVariable($name, $value, "Process")
    }
  }

  $targetPort = $Port
  if ($targetPort -le 0) {
    $targetPort = 4180
    $rawPort = [Environment]::GetEnvironmentVariable("TRADEFLOW_BACKEND_PORT", "Process")
    if (-not [string]::IsNullOrWhiteSpace($rawPort)) {
      $parsedPort = 0
      if ([int]::TryParse($rawPort, [ref]$parsedPort) -and $parsedPort -gt 0 -and $parsedPort -le 65535) {
        $targetPort = $parsedPort
      }
    }
  }

  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $targetPort -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  if ($listeners.Count -eq 0) {
    Write-Host "[PASS] No listening process found on port $targetPort." -ForegroundColor Green
    exit 0
  }

  foreach ($listenerPid in $listeners) {
    try {
      $process = Get-Process -Id $listenerPid -ErrorAction Stop
      Write-Host "[INFO] Port $targetPort listener: PID $listenerPid ($($process.ProcessName))" -ForegroundColor Cyan
      if ($DryRun) {
        continue
      }

      Stop-Process -Id $listenerPid -Force -ErrorAction Stop
      Write-Host "[PASS] Stopped PID $listenerPid ($($process.ProcessName))" -ForegroundColor Green
    } catch {
      Write-Host "[WARN] Failed to stop PID $listenerPid on port ${targetPort}: $($_.Exception.Message)" -ForegroundColor Yellow
      if (-not $DryRun) {
        exit 1
      }
    }
  }

  if ($DryRun) {
    Write-Host "[PASS] Dry run complete; no processes were stopped." -ForegroundColor Green
    exit 0
  }

  $remaining = @(Get-NetTCPConnection -State Listen -LocalPort $targetPort -ErrorAction SilentlyContinue)
  if ($remaining.Count -gt 0) {
    Write-Host "[WARN] One or more listeners remain on port $targetPort after stop attempt." -ForegroundColor Yellow
    exit 1
  }

  Write-Host "[PASS] Port $targetPort is now free." -ForegroundColor Green
  exit 0
} finally {
  Pop-Location
}
