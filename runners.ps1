param(
  [Parameter(Position = 0)]
  [ValidateSet("up", "down", "status", "logs")]
  [string]$Action = "status",

  [Parameter(Position = 1)]
  [ValidateRange(0, 12)]
  [int]$Count = 1,

  [switch]$Fat
)

$ErrorActionPreference = "Stop"
$ComposeFile = Join-Path $PSScriptRoot "docker-compose.runners.yml"

# Load .env if present
$EnvFile = Join-Path $PSScriptRoot ".env"
if (Test-Path $EnvFile) {
  Get-Content $EnvFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
      $idx = $line.IndexOf("=")
      $k = $line.Substring(0, $idx).Trim()
      $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
      if (-not [Environment]::GetEnvironmentVariable($k)) {
        [Environment]::SetEnvironmentVariable($k, $v, "Process")
      }
    }
  }
}

if ($Action -in @("up", "down") -and $env:CI_ALLOW_RUNNERS -cne "true") {
  throw "Runner management disabled. Set CI_ALLOW_RUNNERS=true only for trusted workflows."
}

$OrgName = ([string]$env:ORG_NAME).Trim()
if ($OrgName) { $env:ORG_NAME = $OrgName }

function Get-RegistrationToken {
  $pat = if ($env:GITHUB_RUNNER_PAT) { $env:GITHUB_RUNNER_PAT } elseif ($env:GITHUB_TOKEN) { $env:GITHUB_TOKEN } else { "" }
  if (-not $pat) {
    try {
      $pat = (gh auth token 2>$null).Trim()
    } catch {}
  }
  if (-not $pat) {
    throw "Missing GitHub token with organization runner write access."
  }

  $headers = @{
    Accept                 = "application/vnd.github+json"
    Authorization          = "Bearer $pat"
    "X-GitHub-Api-Version" = "2022-11-28"
    "User-Agent"           = "CI-Control-RunnerScript/0.1"
  }
  try {
    $resp = Invoke-RestMethod -Method Post -Uri "https://api.github.com/orgs/$OrgName/actions/runners/registration-token" -Headers $headers
    return $resp.token
  } catch {
    throw "Could not register runner for $OrgName. Check runner write permissions."
  }
}

if (-not $env:RUNNER_TOKEN) { $env:RUNNER_TOKEN = "status-check" }

switch ($Action) {
  "up" {
    if ($Count -eq 0) {
      docker compose -f $ComposeFile down
      exit $LASTEXITCODE
    }
    $settingsRoot = if ($env:CI_CONTROL_HOME) { $env:CI_CONTROL_HOME } else { $PSScriptRoot }
    $settingsPath = Join-Path $settingsRoot "data/runner-settings.json"
    $capacity = 5
    $managedSlots = 5
    if (Test-Path -LiteralPath $settingsPath) {
      $saved = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
      if ($saved.capacity -ge 1 -and $saved.capacity -le 12) { $capacity = [int]$saved.capacity }
      if ($saved.managedSlots -ge 5 -and $saved.managedSlots -le 12) { $managedSlots = [int]$saved.managedSlots }
    }
    if ($Count -gt $capacity) { throw "Maximum runners: $capacity. Change this in dashboard Settings." }
    if (-not $OrgName) { throw "Set ORG_NAME in .env to start local runners." }
    $env:RUNNER_TOKEN = Get-RegistrationToken
    if ($Fat) {
      $baseLabels = if ($env:RUNNER_LABELS) { $env:RUNNER_LABELS } else { "self-hosted,linux,x64,local" }
      if (-not ($baseLabels -split "," | Where-Object { $_.Trim() -eq "fat-operation" })) {
        $env:RUNNER_LABELS = "$baseLabels,fat-operation"
      }
    }
    $services = 1..$Count | ForEach-Object { "runner-$_" }
    $extra = if ($Count -lt $managedSlots) { ($Count + 1)..$managedSlots | ForEach-Object { "runner-$_" } } else { @() }
    Write-Host "Starting local runners ($($services -join ', ')) for $OrgName (short-lived RUNNER_TOKEN)..." -ForegroundColor Cyan
    if ($extra.Count -gt 0) {
      docker compose -f $ComposeFile rm -sf @extra 2>$null | Out-Null
    }
    docker compose -f $ComposeFile up -d --no-recreate @services
    exit $LASTEXITCODE
  }
  "down" {
    Write-Host "Stopping local runners..." -ForegroundColor Yellow
    docker compose -f $ComposeFile down
    exit $LASTEXITCODE
  }
  "status" {
    docker compose -f $ComposeFile ps -a
    exit $LASTEXITCODE
  }
  "logs" {
    docker compose -f $ComposeFile logs -f --tail=100
    exit $LASTEXITCODE
  }
}
