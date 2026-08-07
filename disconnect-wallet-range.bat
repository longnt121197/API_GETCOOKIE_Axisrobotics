@echo off
setlocal

pushd "%~dp0"

echo Chay disconnect wallet tren Axis theo khoang profile.
echo GPMLogin can duoc mo san truoc khi chay.
echo.

set "START_INDEX=1"
set /p "START_INDEX=Start index [1]: "
if not defined START_INDEX set "START_INDEX=1"

set "END_INDEX=200"
set /p "END_INDEX=End index [200]: "
if not defined END_INDEX set "END_INDEX=200"

set "CONCURRENCY=1"
set /p "CONCURRENCY=Concurrency [1]: "
if not defined CONCURRENCY set "CONCURRENCY=1"

echo.
choice /C YN /N /M "Lay lai cookie sau khi disconnect? [Y/N]: "
if errorlevel 2 (
  set "REGET_COOKIE=N"
) else (
  set "REGET_COOKIE=Y"
)

if /I "%REGET_COOKIE%"=="Y" (
  echo.
  set "OKX_EXTENSION_ID="
  set /p "OKX_EXTENSION_ID=OKX extension ID [default]: "
  echo.
  :prompt_okx_password
  set "OKX_PASSWORD="
  for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "$pw = Read-Host 'OKX wallet password' -AsSecureString; $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pw); try { [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) } finally { if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) } }"`) do set "OKX_PASSWORD=%%P"
  if not defined OKX_PASSWORD (
    echo Mat khau OKX khong duoc de trong. Vui long nhap lai.
    echo.
    goto prompt_okx_password
  )
)

echo.
echo Dang chay disconnect wallet tu profile %START_INDEX% den %END_INDEX% voi %CONCURRENCY% luong...
node "%~dp0scripts\get-axis-cookies-batch.mjs" --disconnect-wallet --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY%
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" goto finish

if /I "%REGET_COOKIE%"=="Y" (
  echo.
  echo Dang xoa cookie cu truoc khi chay lai luong get-cookie voi %CONCURRENCY% luong...
  node "%~dp0scripts\get-axis-cookies-batch.mjs" --clear-required-cookies --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY%
  set "EXIT_CODE=%ERRORLEVEL%"
  if not "%EXIT_CODE%"=="0" goto finish

  echo.
  echo Dang chay lai luong get-cookie tu profile %START_INDEX% den %END_INDEX% voi %CONCURRENCY% luong...
  if defined OKX_EXTENSION_ID (
    node "%~dp0scripts\get-axis-cookies-batch.mjs" --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY% --okx-extension-id "%OKX_EXTENSION_ID%" --okx-password "%OKX_PASSWORD%"
  ) else (
    node "%~dp0scripts\get-axis-cookies-batch.mjs" --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY% --okx-password "%OKX_PASSWORD%"
  )
  set "EXIT_CODE=%ERRORLEVEL%"
)

:finish
echo.
if "%EXIT_CODE%"=="0" (
  echo Done.
) else (
  echo Failed with exit code %EXIT_CODE%.
)

pause
popd
exit /b %EXIT_CODE%
