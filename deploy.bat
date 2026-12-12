@echo off
REM Rebuild and restart Sparrow, reliably picking up code changes.
cd /d "%~dp0"

docker info >nul 2>&1
if errorlevel 1 (
  echo.
  echo Docker Desktop is not running. Open Docker Desktop, wait for "Engine running", then run this again.
  echo.
  pause
  exit /b 1
)

set CACHEBUST=%RANDOM%%RANDOM%%TIME:~6,5%
echo Rebuilding Sparrow (CACHEBUST=%CACHEBUST%) ...
docker compose up -d --build
if errorlevel 1 (
  echo.
  echo Build or start failed. See the output above.
  pause
  exit /b 1
)
echo.
echo Done. Sparrow is updated. Reload sparrowapp.au.
pause
