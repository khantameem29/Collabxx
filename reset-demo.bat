@echo off
cd /d "%~dp0"
echo This wipes all Collabxx data on this computer and reloads the demo data.
choice /m "Continue"
if errorlevel 2 exit /b 0
node dist\server.cjs --reset
pause
