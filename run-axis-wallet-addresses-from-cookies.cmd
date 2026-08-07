@echo off
setlocal

pushd "%~dp0"

echo Lay dia chi vi embedded Privy bang request tu file cookie.
echo Khong can mo GPMLogin va khong can thao tac trinh duyet.
echo.

set "COOKIE_FILE="
for /f "usebackq delims=" %%F in (`powershell -NoProfile -Command "$latest = Get-ChildItem -Path '%~dp0axis-cookies-*' -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($latest) { $candidate = Join-Path $latest.FullName 'axis-cookies.csv'; if (Test-Path $candidate) { Write-Output $candidate } }"`) do set "COOKIE_FILE=%%F"

if defined COOKIE_FILE echo File cookie moi nhat: %COOKIE_FILE%
set /p "COOKIE_FILE=Cookie CSV/JSON/TXT [%COOKIE_FILE%]: "
if not defined COOKIE_FILE (
  echo Khong tim thay file cookie. Hay nhap duong dan file.
  set "EXIT_CODE=1"
  goto finish
)

set "CONCURRENCY=5"
set /p "CONCURRENCY=Concurrency [5]: "
if not defined CONCURRENCY set "CONCURRENCY=5"

echo.
echo Dang goi Privy sessions API de lay vi Ethereum embedded...

if exist "%~dp0axis-wallet-addresses-from-cookies.exe" goto run_exe
if exist "%~dp0scripts\get-axis-wallet-addresses-from-cookies.mjs" goto run_node

echo Khong tim thay axis-wallet-addresses-from-cookies.exe hoac script Node.
set "EXIT_CODE=1"
goto finish

:run_exe
"%~dp0axis-wallet-addresses-from-cookies.exe" --input "%COOKIE_FILE%" --concurrency "%CONCURRENCY%" %*
set "EXIT_CODE=%ERRORLEVEL%"
goto finish

:run_node
node "%~dp0scripts\get-axis-wallet-addresses-from-cookies.mjs" --input "%COOKIE_FILE%" --concurrency "%CONCURRENCY%" %*
set "EXIT_CODE=%ERRORLEVEL%"

:finish
echo.
if "%EXIT_CODE%"=="0" (
  echo Done. Mo thu muc axis-wallet-addresses-from-cookies-ngay-gio moi nhat de xem CSV.
) else (
  echo Script loi voi ma %EXIT_CODE%.
)

if not defined AXIS_NO_PAUSE pause
popd
exit /b %EXIT_CODE%

