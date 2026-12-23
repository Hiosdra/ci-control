param(
  [switch]$Uninstall,
  [switch]$Status
)

$ErrorActionPreference = "Stop"
$RunRegPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RegName = "CIControl"

$BgScript = Join-Path $PSScriptRoot "run-background.ps1"
$LaunchArgs = "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$BgScript`""
$RegValue = "C:\Windows\System32\conhost.exe $LaunchArgs"

function Test-ServerUp {
  try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:4319/api/state" -UseBasicParsing -TimeoutSec 2
    return $res.StatusCode -eq 200
  } catch {
    return $false
  }
}

if ($Status) {
  $val = (Get-ItemProperty -Path $RunRegPath -Name $RegName -ErrorAction SilentlyContinue).$RegName
  $activeRegName = $RegName

  $up = Test-ServerUp
  [PSCustomObject]@{
    AutostartInstalled = [bool]$val
    RegistryKey        = "$RunRegPath\$activeRegName"
    Command            = $val
    Http4319Up         = $up
    LogFile            = Join-Path $PSScriptRoot "logs\server.log"
  } | Format-List
  exit 0
}

if ($Uninstall) {
  Remove-ItemProperty -Path $RunRegPath -Name $RegName -ErrorAction SilentlyContinue

  Write-Host "Removed '$RegName' from HKCU Run." -ForegroundColor Yellow

  Get-Process -Name "node", "powershell" -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      $cmd = (Get-WmiObject Win32_Process -Filter "ProcessId = $($_.Id)" -ErrorAction SilentlyContinue).CommandLine
      if ($cmd -and ($cmd.Contains($BgScript) -or ($cmd.Contains("$PSScriptRoot\node_modules\tsx\") -and $cmd.Contains("server/index.ts")))) {
        Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
      }
    } catch {}
  }
  Write-Host "Stopped CI Control background processes." -ForegroundColor Yellow
  exit 0
}

# Register in HKCU\...\CurrentVersion\Run using conhost --headless (no VBScript, no console window)
Set-ItemProperty -Path $RunRegPath -Name $RegName -Value $RegValue

Write-Host "Registered startup in HKCU Run: $RegName (conhost --headless)" -ForegroundColor Green

if (Test-ServerUp) {
  Write-Host "Server already running at http://127.0.0.1:4319." -ForegroundColor Cyan
} else {
  Start-Process -FilePath "C:\Windows\System32\conhost.exe" -ArgumentList $LaunchArgs -WorkingDirectory $PSScriptRoot
  for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Seconds 1
    if (Test-ServerUp) { break }
  }
  if (Test-ServerUp) {
    Write-Host "Started dashboard at http://127.0.0.1:4319" -ForegroundColor Green
  } else {
    Write-Host "Started in background. Check logs\server.log." -ForegroundColor Yellow
  }
}
