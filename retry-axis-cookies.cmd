@echo off
setlocal
set "BASE_DIR=%~dp0"
set "RETRY_FILE=%BASE_DIR%axis-cookies.errors.json"

for /f "usebackq delims=" %%F in (`powershell -NoProfile -Command "$latest = Get-ChildItem -Path '%BASE_DIR%' -Directory -Filter 'axis-cookies-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($latest) { $candidate = Join-Path $latest.FullName 'axis-cookies.errors.json'; if (Test-Path $candidate) { Write-Output $candidate } }"`) do set "RETRY_FILE=%%F"

node "%~dp0scripts\get-axis-cookies-batch.mjs" --retry-errors-from "%RETRY_FILE%" %*
