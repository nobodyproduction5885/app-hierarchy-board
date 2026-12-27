@echo off
setlocal
node "%~dp0scripts\desktop.mjs" dev
if errorlevel 1 pause
