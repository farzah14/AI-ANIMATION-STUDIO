@echo off
REM AI Animation Studio v1.7 — Smart Installer Launcher (Windows)
setlocal
set "SCRIPT_DIR=%~dp0"
where powershell >nul 2>&1
if errorlevel 1 goto nodeFallback
powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%install.ps1" %*
exit /b %ERRORLEVEL%
:nodeFallback
where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo AI ANIMATION STUDIO - Smart Installer v1.7
    echo Node.js 22 or newer is required. Download from https://nodejs.org/
    exit /b 1
)
node "%SCRIPT_DIR%scripts\installer.js" %*
exit /b %ERRORLEVEL%
