@echo off
rem AutoGLM Traditional Chinese Patch - double-click to run.
rem Keep this file ASCII-only: cmd.exe mis-reads the lines that follow a line containing non-ASCII text.
cd /d "%~dp0"
where node >nul 2>&1 || (echo [ERROR] Node.js not found. Please install it from https://nodejs.org/ and run again. & pause & exit /b 1)
if not exist "node_modules\@electron\asar\package.json" (
    echo Installing dependencies with npm install ...
    call npm install || (echo [ERROR] npm install failed. Check your network connection and try again. & pause & exit /b 1)
)
net session >nul 2>&1
if %errorlevel%==0 goto run

echo ============================================
echo  AutoGLM Traditional Chinese Patch
echo  Administrator rights are required.
echo  A UAC prompt will appear - please click Yes.
echo ============================================
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b

:run
title AutoGLM Traditional Chinese Patch
node patch.cjs %*
if errorlevel 1 (
    echo.
    echo The script did not finish. Read the messages above.
    pause
    exit /b 1
)
echo.
echo Done. You can close this window.
pause >nul
