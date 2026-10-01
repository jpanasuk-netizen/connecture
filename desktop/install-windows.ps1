$ErrorActionPreference = 'Stop'
$repoCmd = Join-Path $PSScriptRoot 'Connecture.cmd'
if (-not (Test-Path -LiteralPath $repoCmd)) {
  throw "Missing $repoCmd"
}
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'Connecture.lnk'
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = Join-Path $env:SystemRoot 'System32\cmd.exe'
$lnk.Arguments = "/c `"$repoCmd`""
$lnk.WorkingDirectory = $env:USERPROFILE
$lnk.WindowStyle = 1
$lnk.Description = 'Connecture — click a bot and talk'
$lnk.Save()
Write-Output "Shortcut: $lnkPath"
