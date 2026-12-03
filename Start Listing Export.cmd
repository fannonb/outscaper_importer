@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 22.18 or newer to run Listing Export.
    pause
    exit /b 1
)
if not exist "node_modules\next\dist\bin\next" (
    call npm ci --ignore-scripts --no-audit --no-fund
    if errorlevel 1 goto failed
)
node scripts\launch-local.js
if errorlevel 1 goto failed
exit /b 0

:failed
echo Listing Export could not start. See the message above.
pause
exit /b 1
