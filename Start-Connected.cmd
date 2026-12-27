@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.16 or newer is required for the SQLite runtime.
  pause
  exit /b 1
)
node "%~dp0runtime\server.mjs" --open
if errorlevel 1 pause
