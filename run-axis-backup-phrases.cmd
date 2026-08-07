@echo off
setlocal
pushd "%~dp0"

node "%~dp0scripts\backup-axis-wallet-phrases-batch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Backup phrase ket thuc voi ma %EXIT_CODE%.
  echo Xem file errors JSON va log trong thu muc axis-wallet-phrases-* moi nhat.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)

popd
exit /b %EXIT_CODE%
