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

REM Stamp the build with the current commit and version for the footer.
set COMMIT=dev
for /f "delims=" %%i in ('git rev-parse --short HEAD 2^>nul') do set COMMIT=%%i
set VERSION=0.1.0
for /f "delims=" %%i in ('node -p "require('./apps/web/package.json').version" 2^>nul') do set VERSION=%%i
set VITE_COMMIT=%COMMIT%
set VITE_VERSION=%VERSION%

set CACHEBUST=%RANDOM%%RANDOM%%TIME:~6,5%
echo Rebuilding Sparrow v%VERSION% (%COMMIT%) ...
docker compose up -d --build
if errorlevel 1 (
  echo.
  echo Build or start failed. See the output above.
  pause
  exit /b 1
)
echo.
echo Done. Sparrow v%VERSION% (%COMMIT%) is updated. Reload sparrowapp.au.
pause
