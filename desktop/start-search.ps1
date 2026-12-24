# Windows PowerShell 5.1. Keep the old SearXNG deployment and model process intact.
[CmdletBinding()]
param([switch]$SearchOnly)
$ErrorActionPreference = 'Stop'

function Test-LoyalServer {
  try {
    return (Invoke-RestMethod -Uri 'http://127.0.0.1:8095/health' -TimeoutSec 3 -MaximumRedirection 0).status -eq 'ok'
  } catch { return $false }
}

function Start-LoyalProfile {
  if (Test-LoyalServer) { Write-Host 'Loyal is already running.'; return }
  if (Get-NetTCPConnection -LocalPort 8095 -State Listen -ErrorAction SilentlyContinue) {
    Write-Warning 'Port 8095 is busy. Leaving its process untouched.'
    return
  }
  $python = Join-Path $env:LOCALAPPDATA 'Python\pythoncore-3.14-64\pythonw.exe'
  $hub = 'D:\OfflineAI-Hub\hub.py'
  if (!(Test-Path -LiteralPath $python) -or !(Test-Path -LiteralPath $hub)) {
    Write-Warning 'OfflineAI-Hub launcher not found. Start Loyal manually.'
    return
  }
  Start-Process -FilePath $python -WorkingDirectory 'D:\OfflineAI-Hub' -ArgumentList '"D:\OfflineAI-Hub\hub.py" --run loyal'
}

if (!$SearchOnly) {
  try { Start-LoyalProfile } catch { Write-Warning $_.Exception.Message }
}
& wsl.exe -d Ubuntu -e bash /home/jpanasuk/connecture/desktop/start-search-wsl.sh
if ($LASTEXITCODE -ne 0) { throw 'Ubuntu SearXNG startup failed. Check Docker inside WSL.' }
