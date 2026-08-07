@echo off
setlocal
node "%~dp0scripts\get-axis-cookies-batch.mjs" --export-wallet-addresses %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Script loi voi ma %EXIT_CODE%.
  echo Neu chua mo GPMLogin thi hay mo len roi chay lai.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)
exit /b %EXIT_CODE%
