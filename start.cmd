@echo off
chcp 65001 >nul
cd /d "%~dp0"
node replace-text.mjs
echo.
pause
