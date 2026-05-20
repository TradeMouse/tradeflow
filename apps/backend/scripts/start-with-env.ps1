param(
  [string]$EnvFile = ".env"
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendRoot = Resolve-Path (Join-Path $scriptDir "..")
$repoRoot = Resolve-Path (Join-Path $backendRoot "..\..")

Push-Location $backendRoot
try {
  $resolvedEnvFile = if ([System.IO.Path]::IsPathRooted($EnvFile)) {
    $EnvFile
  } else {
    Join-Path $backendRoot $EnvFile
  }

  if (Test-Path -LiteralPath $resolvedEnvFile) {
    $loadedCount = 0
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
      $loadedCount++
    }

    Write-Host "[PASS] Loaded $loadedCount env var(s) from $resolvedEnvFile" -ForegroundColor Green
  } else {
    Write-Host "[WARN] Env file not found at $resolvedEnvFile. Starting backend with existing process env only." -ForegroundColor Yellow
  }

  $backendPort = 4180
  $rawPort = [Environment]::GetEnvironmentVariable("TRADEFLOW_BACKEND_PORT", "Process")
  if (-not [string]::IsNullOrWhiteSpace($rawPort)) {
    $parsedPort = 0
    if ([int]::TryParse($rawPort, [ref]$parsedPort) -and $parsedPort -gt 0 -and $parsedPort -le 65535) {
      $backendPort = $parsedPort
    }
  }

  $portProbe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $backendPort)
  try {
    $portProbe.Start()
  } catch {
    Write-Host "[FAIL] Backend port $backendPort is already in use or unavailable." -ForegroundColor Red
    Write-Host "       Stop the running backend process or change TRADEFLOW_BACKEND_PORT before retrying." -ForegroundColor Yellow
    exit 1
  } finally {
    try {
      $portProbe.Stop()
    } catch {
      # ignore
    }
  }

  $localNode = Join-Path $repoRoot "tools\node-v24.15.0\node.exe"
  $nodeExecutable = if (Test-Path -LiteralPath $localNode) { $localNode } else { "node" }

  Write-Host "[INFO] Starting backend with $nodeExecutable src/server.js" -ForegroundColor Cyan
  & $nodeExecutable "src/server.js"
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
