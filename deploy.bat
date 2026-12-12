@echo off
REM Rebuild and restart Sparrow, reliably picking up code changes.
cd /d "%~dp0"
set CACHEBUST=%RANDOM%%RANDOM%%TIME:~6,5%
echo Rebuilding Sparrow (CACHEBUST=%CACHEBUST%) ...
docker compose up -d --build
echo.
echo Done. Sparrow is updated. Reload sparrowapp.au.
pause
