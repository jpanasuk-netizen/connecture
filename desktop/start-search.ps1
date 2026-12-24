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

function Test-DesktopEngine {
  try {
    $os = & $docker --context desktop-linux info --format '{{.OSType}}' 2>$null
    return ($LASTEXITCODE -eq 0 -and $os -eq 'linux')
  } catch { return $false }
}

function Start-ConnectureSearch {
  $docker = Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'
  if (!(Test-Path -LiteralPath $docker)) {
    $docker = (Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  }
  if (!$docker) { throw 'Install Docker Desktop for Windows with Linux containers and run it once.' }
  if (!(Test-DesktopEngine)) {
    $app = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (!(Test-Path -LiteralPath $app)) { throw 'Start Docker Desktop in Linux container mode.' }
    Start-Process -FilePath $app
    $until = (Get-Date).AddSeconds(100)
    while (!(Test-DesktopEngine)) {
      if ((Get-Date) -gt $until) { throw 'Docker Desktop is not ready. Finish setup and retry.' }
      Start-Sleep 2
    }
  }
  $name = 'connecture-search-v1'
  $names = & $docker --context desktop-linux ps -a --format '{{.Names}}'
  if ($LASTEXITCODE -ne 0) { throw 'Cannot list Docker containers.' }
  if ($names -contains $name) {
    $labels = & $docker --context desktop-linux inspect --format '{{json .Config.Labels}}' $name
    $owner = ($labels | ConvertFrom-Json).'connecture.search'
    if ($owner -ne 'v1') { throw 'Container name collision. No changes made.' }
    & $docker --context desktop-linux start $name | Out-Null
  } else {
    $dir = Join-Path $env:LOCALAPPDATA 'Connecture\Search-v1'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $file = Join-Path $dir 'settings.yml'
    if (!(Test-Path -LiteralPath $file)) {
      $bytes = New-Object byte[] 32
      $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
      try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
      $secret = [Convert]::ToBase64String($bytes)
      $yaml = @"
use_default_settings: true
general:
  instance_name: "Connecture Search"
server:
  secret_key: "$secret"
  bind_address: "0.0.0.0"
  port: 8080
  limiter: false
  public_instance: false
search:
  formats:
    - html
    - json
"@
      [IO.File]::WriteAllText($file, $yaml, [Text.UTF8Encoding]::new($false))
    }
    & $docker --context desktop-linux run --detach --name $name --label connecture.search=v1 --restart unless-stopped --publish 127.0.0.1:18081:8080 --volume "${dir}:/etc/searxng" docker.io/searxng/searxng:latest
  }
  if ($LASTEXITCODE -ne 0) { throw 'Could not start Connecture Search. Check Docker and port 18081.' }
  for ($n = 0; $n -lt 30; $n++) {
    try {
      $info = Invoke-RestMethod -Uri 'http://127.0.0.1:18081/config' -TimeoutSec 2 -MaximumRedirection 0
      if ($info.instance_name -eq 'Connecture Search') { Write-Host 'Connecture Search ready on 18081.'; return }
    } catch {}
    Start-Sleep 2
  }
  throw 'Search failed its readiness check. Inspect docker logs connecture-search-v1.'
}

if (!$SearchOnly) {
  try { Start-LoyalProfile } catch { Write-Warning $_.Exception.Message }
}
Start-ConnectureSearch
