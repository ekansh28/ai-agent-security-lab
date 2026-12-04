@echo off
rem AgentRange launcher for Windows: starts the local server and opens the dashboard.
rem Needs only Python 3.10+ (standard library). Close this window or press Ctrl+C to stop.
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.10 or newer from python.org and tick "Add python.exe to PATH".
  pause
  exit /b 1
)
set PORT=8000
if not "%1"=="" set PORT=%1
echo Starting AgentRange on http://127.0.0.1:%PORT%  (local only)
start "" "http://127.0.0.1:%PORT%"
python -m agentrange.server --port %PORT%
pause
