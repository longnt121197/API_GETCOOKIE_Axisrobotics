@echo off
setlocal
pushd "%~dp0"

if exist "%~dp0axis-send-gas.exe" goto run_exe
if exist "%~dp0scripts\send-base-gas-batch.mjs" goto run_node

echo Khong tim thay axis-send-gas.exe hoac scripts\send-base-gas-batch.mjs.
set "EXIT_CODE=1"
goto finish

:run_exe
"%~dp0axis-send-gas.exe" %*
set "EXIT_CODE=%ERRORLEVEL%"
goto finish

:run_node
node "%~dp0scripts\send-base-gas-batch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

:finish
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Tool dung voi ma %EXIT_CODE%.
  echo Xem axis-gas.log va axis-gas.manual-check.json trong thu muc axis-gas-results-* moi nhat.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)

popd
exit /b %EXIT_CODE%
