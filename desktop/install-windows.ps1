param([string]$TrayBinary = '', [string]$DesktopBinary = '')
$ErrorActionPreference = 'Stop'
$repoCmd = Join-Path $PSScriptRoot 'Connecture.cmd'
if (-not (Test-Path -LiteralPath $repoCmd)) {
  throw "Missing $repoCmd"
}
$local = Join-Path $env:LOCALAPPDATA 'Connecture\Launcher'
New-Item -ItemType Directory -Force -Path $local | Out-Null
Copy-Item -LiteralPath $repoCmd -Destination $local -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-search.ps1') -Destination $local -Force
if (!$DesktopBinary) {
  $DesktopBinary = @((Join-Path $PSScriptRoot 'native\target\release\connecture-desktop.exe'), 'D:\connecture-tauri-build\target\release\connecture-desktop.exe') | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
}
if ($DesktopBinary) { Copy-Item -LiteralPath $DesktopBinary -Destination (Join-Path $local 'connecture-desktop.exe') -Force }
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

# A supplied build is optional. Keep the launcher usable on hosts without Rust.
if (!$TrayBinary -and (Get-Command cargo.exe -ErrorAction SilentlyContinue)) {
  $manifest = Join-Path $PSScriptRoot 'companion\Cargo.toml'
  $target = Join-Path $env:LOCALAPPDATA 'Connecture\rust-target'
  & cargo.exe build --locked --release --manifest-path $manifest --target-dir $target
  if ($LASTEXITCODE -eq 0) { $TrayBinary = Join-Path $target 'release\connecture-tray.exe' }
}
if ($TrayBinary) {
  $dest = Join-Path $local 'connecture-tray.exe'
  if (Get-Process -Name connecture-tray -ErrorAction SilentlyContinue) {
    throw 'Exit the Connecture tray using its menu and run the installer again.'
  }
  Copy-Item -LiteralPath $TrayBinary -Destination $dest -Force
  Write-Output "Installed companion at $dest"
} else {
  Write-Warning 'No new companion installed. Supply -TrayBinary or build with Rust and the Windows linker.'
}
