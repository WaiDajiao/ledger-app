@echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 goto :failed
)

if not exist "dist\client\index.html" (
  echo Building web app...
  call npm run build
  if errorlevel 1 goto :failed
)

echo Starting ledger...
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:3000"
node dist\server\index.js
goto :end

:failed
echo.
echo Startup failed. Send the error text in this window to the assistant.
pause

:end
endlocal
