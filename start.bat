@echo off
title News Voice - Complete System (Bot, CRM, Dashboard ^& Tunnel)
cd /d "%~dp0"

echo ====================================================
echo       News Voice - Complete System Starter
echo ====================================================
echo.

:: Check if Node.js is installed
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed or not found in PATH!
    echo Please install Node.js from https://nodejs.org/
    echo.
    pause
    exit /b 1
)

:: Check if dependencies are installed
if not exist "node_modules\" (
    echo [INFO] node_modules not found. Running npm install...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] npm install failed!
        pause
        exit /b 1
    )
)

echo [INFO] Starting News Voice WhatsApp Bot, Dashboard, and Ngrok Tunnel...
echo [INFO] Press Ctrl+C anytime to stop.
echo.

:: Clean any lingering headless puppeteer chrome processes and stale port 3050 listeners
powershell -NoProfile -Command "Get-Process -Name chrome -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*puppeteer*' } | Stop-Process -Force -ErrorAction SilentlyContinue; (Get-NetTCPConnection -LocalPort 3050 -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }" 2>nul

node index.js

echo.
echo [INFO] Process terminated.
pause
