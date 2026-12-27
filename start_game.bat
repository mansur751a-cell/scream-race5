@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

echo ========================================
echo        SCREAM RACE - START
echo ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed.
  echo Install Node.js LTS and run this file again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing required modules for the first launch...
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

echo.
echo Starting game server...
start "SCREAM RACE SERVER" cmd /k "cd /d "%~dp0" && node server.js"
timeout /t 2 /nobreak >nul
start "" http://localhost:3000

echo.
echo Game opened in the browser.
echo Keep the black server window open during the game.
echo.
