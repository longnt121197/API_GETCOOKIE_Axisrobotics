@echo off
setlocal
pushd "%~dp0"

set "LATEST_ERROR="
for /f "delims=" %%D in ('dir /b /ad /o-d axis-cookies-and-phrases-* 2^>nul') do (
  if exist "%%D\axis-wallet-phrases.errors.json" (
    set "LATEST_ERROR=%%D\axis-wallet-phrases.errors.json"
    goto :found
  )
)

echo Khong tim thay file loi cua lan lay cookie va backup phrase truoc.
echo Hay chay run-axis-cookies-and-backup-phrases.cmd truoc.
popd
pause
exit /b 1

:found
echo Retry tu file: %LATEST_ERROR%
node "%~dp0scripts\get-axis-cookies-and-backup-phrases-batch.mjs" --retry-errors-from "%LATEST_ERROR%" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo Retry lay cookie va backup phrase ket thuc voi ma %EXIT_CODE%.
  echo %CMDCMDLINE% | findstr /I /C:" /c " >nul
  if not errorlevel 1 pause
)

popd
exit /b %EXIT_CODE%
