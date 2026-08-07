@echo off
setlocal
node "%~dp0scripts\sign-axis-history-batch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Script loi voi ma %EXIT_CODE%.
  echo Hay dam bao GPMLogin dang mo va Local API da san sang, roi chay lai.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)
exit /b %EXIT_CODE%
