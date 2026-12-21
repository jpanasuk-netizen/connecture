@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Connecture AI Watercooler
echo Installing AI Watercooler in Ubuntu on WSL...
echo Your original Connecture checkout and shortcut will stay in place.
echo This copy uses your local Connecture settings and conversation history.
echo.
if not exist "%~dp0app\watercooler.tar.gz" (
  echo Extract the entire ZIP first, then double-click Install Watercooler.cmd.
  goto problem
)
where.exe wsl.exe >nul 2>nul
if errorlevel 1 (
  echo This package needs Ubuntu on Windows Subsystem for Linux.
  goto problem
)
wsl.exe -d Ubuntu --cd "%~dp0." --exec /bin/bash app/install.sh
if errorlevel 1 goto problem
powershell.exe -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$file = Join-Path ([Environment]::GetFolderPath('Desktop')) 'AI Watercooler.lnk';" ^
  "$shell = New-Object -ComObject WScript.Shell;" ^
  "$link = $shell.CreateShortcut($file);" ^
  "$description = 'Connecture AI Watercooler (Ubuntu)';" ^
  "if ((Test-Path -LiteralPath $file) -and $link.Description -ne $description) { throw 'A different shortcut already has this name.' };" ^
  "$link.TargetPath = Join-Path $env:SystemRoot 'System32\wsl.exe';" ^
  "$link.Arguments = '-d Ubuntu --cd ~ --exec /bin/bash .local/share/connecture-watercooler/@BUILD@/start.sh';" ^
  "$link.WorkingDirectory = $env:USERPROFILE;" ^
  "$link.Description = $description;" ^
  "$link.Save(); Write-Output 'AI Watercooler shortcut ready.'"
if errorlevel 1 echo Could not create the shortcut. Run this file again to open the app.
wsl.exe -d Ubuntu --cd ~ --exec /bin/bash .local/share/connecture-watercooler/@BUILD@/start.sh
if errorlevel 1 goto problem
exit /b 0

:problem
echo.
echo Please check the message above and the included README.
pause
exit /b 1
