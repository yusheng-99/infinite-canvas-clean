@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\sharp\package.json" (
  call npm install --no-audit --no-fund
  if errorlevel 1 exit /b 1
)
echo Open http://127.0.0.1:8766 in your browser.
call npm start
pause
