@echo off
REM ---------------------------------------------------------------------------
REM  Redline — zero-install launcher.
REM
REM  Opens a separate Edge window with Redline already loaded, using its own
REM  throwaway profile. Nothing is installed and your normal Edge is untouched.
REM
REM  Good for: trying it right now, or reviewing local HTML files.
REM  For everyday use, do the 4-click permanent install in README.md instead
REM  so the button lives in your real Edge alongside your logins and tabs.
REM ---------------------------------------------------------------------------

setlocal
set "EXT=%~dp0"
if "%EXT:~-1%"=="\" set "EXT=%EXT:~0,-1%"
set "PROFILE=%LOCALAPPDATA%\RedlineEdgeProfile"

set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" (
  echo Could not find msedge.exe in the usual places.
  echo Edit this file and set EDGE to your Edge path.
  pause
  exit /b 1
)

if not exist "%PROFILE%" mkdir "%PROFILE%"

echo Launching Edge with Redline loaded...
echo   extension: %EXT%
echo   profile:   %PROFILE%
echo.
echo Click the Redline puzzle-piece icon in the toolbar to arm it on a page.

start "" "%EDGE%" ^
  --user-data-dir="%PROFILE%" ^
  --disable-extensions-except="%EXT%" ^
  --load-extension="%EXT%" ^
  --allow-file-access-from-files ^
  %1

endlocal
