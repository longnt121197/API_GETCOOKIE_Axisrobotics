@echo off
setlocal
pushd "%~dp0"

node "%~dp0scripts\get-axis-cookies-and-backup-phrases-batch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Lay cookie va backup phrase ket thuc voi ma %EXIT_CODE%.
  echo Xem file errors JSON va log trong thu muc axis-cookies-and-phrases-* moi nhat.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)

popd
exit /b %EXIT_CODE%
