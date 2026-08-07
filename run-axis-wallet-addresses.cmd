@echo off
setlocal
pushd "%~dp0"

if exist "%~dp0axis-wallet-addresses.exe" goto run_exe
if exist "%~dp0scripts\get-axis-wallet-addresses-batch.mjs" goto run_node

echo Khong tim thay axis-wallet-addresses.exe hoac scripts\get-axis-wallet-addresses-batch.mjs.
set "EXIT_CODE=1"
goto finish

:run_exe
"%~dp0axis-wallet-addresses.exe" %*
set "EXIT_CODE=%ERRORLEVEL%"
goto finish

:run_node
node "%~dp0scripts\get-axis-wallet-addresses-batch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

:finish
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Script loi voi ma %EXIT_CODE%.
  echo Xem file errors JSON va log trong thu muc axis-wallet-addresses-* moi nhat.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)

popd
exit /b %EXIT_CODE%
