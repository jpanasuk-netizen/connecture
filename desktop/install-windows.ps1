$ErrorActionPreference = 'Stop'
$repoCmd = Join-Path $PSScriptRoot 'Connecture.cmd'
if (-not (Test-Path -LiteralPath $repoCmd)) {
  throw "Missing $repoCmd"
}
$local = Join-Path $env:LOCALAPPDATA 'Connecture\Launcher'
New-Item -ItemType Directory -Force -Path $local | Out-Null
Copy-Item -LiteralPath $repoCmd -Destination $local -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-search.ps1') -Destination $local -Force
$repoCmd = Join-Path $local 'Connecture.cmd'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'Connecture.lnk'
if ((Test-Path -LiteralPath $lnkPath) -and !(Test-Path -LiteralPath "$local\previous.lnk")) {
  Copy-Item -LiteralPath $lnkPath -Destination "$local\previous.lnk"
}
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = Join-Path $env:SystemRoot 'System32\cmd.exe'
$lnk.Arguments = "/c `"$repoCmd`""
$lnk.WorkingDirectory = $env:USERPROFILE
$lnk.WindowStyle = 1
$lnk.Description = 'Connecture - Loyal, SearXNG and Mission Control'
$lnk.Save()
Write-Output "Shortcut: $lnkPath"
