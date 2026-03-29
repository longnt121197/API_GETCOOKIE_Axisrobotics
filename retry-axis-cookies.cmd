@echo off
node "%~dp0scripts\get-axis-cookies-batch.mjs" --retry-errors-from "%~dp0axis-cookies.errors.json" %*
