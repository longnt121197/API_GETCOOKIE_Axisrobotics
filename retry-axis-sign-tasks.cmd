@echo off
setlocal
set "BASE_DIR=%~dp0"
set "RETRY_FILE=%BASE_DIR%axis-sign-tasks.errors.json"

for /f "usebackq delims=" %%F in (`powershell -NoProfile -Command "$latest = Get-ChildItem -Path '%BASE_DIR%' -Directory -Filter 'axis-sign-tasks-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($latest) { $candidate = Join-Path $latest.FullName 'axis-sign-tasks.errors.json'; if (Test-Path $candidate) { Write-Output $candidate } }"`) do set "RETRY_FILE=%%F"

node "%~dp0scripts\sign-axis-history-batch.mjs" --retry-errors-from "%RETRY_FILE%" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Script loi voi ma %EXIT_CODE%.
  echo Hay dam bao GPMLogin dang mo va Local API da san sang, roi chay lai.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)
exit /b %EXIT_CODE%
