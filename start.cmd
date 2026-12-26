@echo off
setlocal
cd /d "%~dp0"
title Deskhand
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "process.exit(+process.versions.node.split('.')[0]>=24?0:1)"
if errorlevel 1 goto nonode
if exist "node_modules\playwright-core\package.json" goto run
echo Deskhand is being prepared for the first start. This takes a minute.
call npm ci --omit=dev --no-fund --no-audit
if errorlevel 1 goto failed
:run
node --disable-warning=ExperimentalWarning src\main.js start --open
if errorlevel 1 goto failed
timeout /t 3 >nul 2>nul
exit /b 0
:nonode
echo Deskhand needs Node.js 24 or newer. Install it from https://nodejs.org and start this file again.
pause
exit /b 1
:failed
echo.
echo Deskhand was not started. The lines above say why.
pause
exit /b 1
