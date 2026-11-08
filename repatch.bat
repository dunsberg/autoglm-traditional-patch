@echo off
chcp 65001 >nul
net session >nul 2>&1
if %errorlevel%==0 goto run

echo ============================================
echo  AutoGLM 繁体补丁 - 需要管理员权限
echo  即将弹出 UAC 视窗，请按「是」
echo ============================================
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b

:run
title AutoGLM Traditional Chinese Patch
cd /d "%~dp0"
where node >nul 2>&1 || (
  echo [错误] 未找到 Node.js，请先安装: https://nodejs.org/
  pause & exit /b 1
)
if not exist "node_modules\opencc-js\package.json" (
  echo 首次运行，安装依赖...
  call npm install || ( echo [错误] npm install 失败 & pause & exit /b 1 )
)
node patch.cjs %*
echo.
pause
