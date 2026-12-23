$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot

$LogDir = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir "server.log"

function Write-Log([string]$msg) {
  $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -Path $LogFile -Value "[$ts] $msg" -Encoding UTF8
}

# Rotate log if > 5 MB
if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 5MB)) {
  Move-Item -Force $LogFile "$LogFile.old"
}

if (-not (Test-Path (Join-Path $PSScriptRoot "dist\index.html"))) {
  Write-Log "dist/ missing - running npm run build..."
  & npm.cmd run build *>> $LogFile
}

$TsxCli = Join-Path $PSScriptRoot "node_modules\tsx\dist\cli.mjs"

while ($true) {
  Write-Log "Starting CI Control (tsx watch server/index.ts)..."
  & node.exe $TsxCli watch server/index.ts *>> $LogFile
  $code = $LASTEXITCODE
  Write-Log "Process exited with code $code. Restarting in 5s..."
  Start-Sleep -Seconds 5
}
