@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 is required. Install Node.js and reopen this file.
  pause
  exit /b 1
)
echo TokenBrake - Local demo only. Open the private link below in your browser.
node "%~dp0cli.cjs" ui --demo
if errorlevel 1 pause
