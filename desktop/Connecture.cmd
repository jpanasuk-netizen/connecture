@echo off
setlocal
cd /d %USERPROFILE%
set "URL=http://localhost:8765/#missions"
set "HEALTH=http://localhost:8765/api/health"
set "HOMEHTML=http://localhost:8765/"

echo Connecture
echo.

where curl >nul 2>&1
if errorlevel 1 (
  echo This launcher needs curl.exe, which ships with Windows 10 and 11.
  pause
  exit /b 1
)

echo Checking Loyal and Connecture Search...
powershell.exe -NoProfile -File "%~dp0start-search.ps1"
if errorlevel 1 echo Search unavailable. Continuing with local features.

echo Checking the desk build...
wsl.exe -d Ubuntu -e bash -lc "cd /home/jpanasuk/connecture && test -f client/dist/index.html || npm run build -w client"
if errorlevel 1 (
  wsl.exe -e bash -lc "cd /home/jpanasuk/connecture && test -f client/dist/index.html || npm run build -w client"
)

curl -fsS -o nul "%HEALTH%"
if %errorlevel%==0 goto checkui

echo Starting the server in WSL...
wsl.exe -d Ubuntu -e systemctl --user start connecture-api.service
if not errorlevel 1 goto servicewait
start "Connecture server" /MIN wsl.exe -d Ubuntu -e bash -lc "cd /home/jpanasuk/connecture && npm run loyal"
:servicewait
set /a n=0

:wait
set /a n+=1
if %n% GTR 45 (
  echo.
  echo Connecture did not answer on port 8765.
  echo Open a terminal in the project and run: npm start
  pause
  exit /b 1
)
ping -n 2 127.0.0.1 >nul
curl -fsS -o nul "%HEALTH%"
if not %errorlevel%==0 goto wait

:checkui
curl -fsS "%HOMEHTML%" | findstr /C:"Connecture" >nul
if errorlevel 1 (
  echo.
  echo The API is up, but this process started before the desk was built.
  echo Stop it and run Connecture again so the window can load.
  pause
  exit /b 1
)

if exist "%~dp0connecture-tray.exe" start "" "%~dp0connecture-tray.exe"
if exist "%~dp0connecture-desktop.exe" (
  start "" "%~dp0connecture-desktop.exe"
  if not errorlevel 1 exit /b 0
)
call :browser
exit /b 0

:browser
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=%URL% --new-window
  goto :eof
)
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if exist "%CHROME%" (
  start "" "%CHROME%" --app=%URL% --new-window
  goto :eof
)
start "" "%URL%"
goto :eof
