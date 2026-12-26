@echo off
setlocal
cd /d "%~dp0"
node --disable-warning=ExperimentalWarning src\main.js stop
timeout /t 3 >nul 2>nul
