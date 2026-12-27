@echo off
setlocal
cd /d "%~dp0"
set HOST=0.0.0.0
echo.
echo Phone and computer must be on the same Wi-Fi.
echo Open this on the phone: http://YOUR-PC-LAN-IP:3000
echo Find the IP with: ipconfig
echo.
call "%~dp0start-local.bat"
endlocal
