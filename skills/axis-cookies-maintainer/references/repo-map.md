# Axis Cookies Repo Map

## Purpose

This repository automates a Windows workflow that opens GPM Login browser profiles, attaches through Chrome DevTools Protocol with Playwright, visits Axis Robotics Hub, and exports the required cookie header for each profile.

## Main Entry Points

- `scripts/get-axis-cookies-batch.mjs`
  - Runtime entry point for listing profiles, starting them, attaching to the browser, collecting cookies, handling OKX popups, and writing outputs.
- `scripts/build-axis-cookies-exe.mjs`
  - Build pipeline for the packaged Windows release.
- `run-axis-cookies.cmd`
  - Simple Windows launcher for the Node script.
- `retry-axis-cookies.cmd`
  - Windows launcher that prefers the latest `axis-cookies-*` folder's `axis-cookies.errors.json`, then falls back to the root error file.
- `README.md`
  - User-facing operating guide and CLI examples.

## Current Feature Map

- Batch profile processing through the GPM local API.
- Sorting and selecting profiles by range or limit.
- Interactive mode that prompts for run configuration when no flags are provided.
- Dedicated `--clear-required-cookies` mode to remove stale required Axis cookies from the current session.
- Dedicated `--disconnect-wallet` mode to open Axis and log out the connected wallet.
- Dedicated `--get-cookie-only` mode to read cookies from the current session without OKX automation.
- Clickable `disconnect-wallet-range.bat` launcher to disconnect a range and optionally run a fresh get-cookie pass afterward.
- CDP attachment to the running browser profile through `playwright-core`.
- Required cookie extraction for:
  - `privy-session`
  - `axis_session`
  - `privy-token`
- Cookie polling plus page reload retries when cookies are missing.
- Automatic OKX wallet unlock flow with password prompt or `OKX_PASSWORD`.
- Automatic Axis wallet-connect flow and popup action handling.
- Parallel profile processing with staggered starts.
- Serialized wallet popup handling through a shared lock to reduce missed popup actions under concurrency.
- Per-run timestamped output directories containing:
  - main JSON results
  - TXT cookie-header lines
  - error-only JSON for retries
  - `axis-cookies.log`
- Windows release build that bundles code, obfuscates it, generates a Node SEA blob, injects it into `axis-cookies.exe`, copies runtime dependencies, and writes release launchers.

## Important Runtime Landmarks

- CLI parsing and defaults start near `parseArgs(...)`.
- Output-folder computation starts near `buildRunOutputPaths(...)`.
- GPM HTTP calls live around `fetchJson(...)`, `listProfiles(...)`, `startProfile(...)`, and `closeProfile(...)`.
- Cookie collection lives around `collectRequiredCookies(...)`, `tryGetRequiredCookies(...)`, `waitForCookiesWithReloads(...)`, `clearRequiredCookiesFromCurrentSession(...)`, `getCookieResultFromCurrentSession(...)`, and `getCookieResultWithWalletFlow(...)`.
- Axis disconnect helpers live around `disconnectWalletOnAxis(...)` and `openAxisWalletMenu(...)`.
- OKX helpers live around `ensureOkxUnlocked(...)`, `waitForOkxStage(...)`, `runOkxActionRound(...)`, and `connectWalletOnAxis(...)`.
- Per-profile execution lives in `processProfile(...)`.
- Multi-worker orchestration lives in `runProfiles(...)`.

## Commands

- `.\run-axis-cookies.cmd`
- `.\retry-axis-cookies.cmd`
- `.\disconnect-wallet-range.bat`
- `node scripts/get-axis-cookies-batch.mjs --help`
- `node scripts/get-axis-cookies-batch.mjs --start-index 20 --end-index 25 --concurrency 3`
- `node scripts/get-axis-cookies-batch.mjs --clear-required-cookies --start-index 1 --end-index 5`
- `node scripts/get-axis-cookies-batch.mjs --disconnect-wallet --start-index 1 --end-index 5`
- `node scripts/get-axis-cookies-batch.mjs --get-cookie-only --start-index 1 --end-index 5`
- `node scripts/get-axis-cookies-batch.mjs --retry-errors-from axis-cookies.errors.json --concurrency 2`
- `node scripts/build-axis-cookies-exe.mjs`

## Debug Notes

- Relative output paths intentionally resolve differently for `node` runs and packaged `.exe` runs.
- `--concurrency` affects profile startup, but wallet interactions are still serialized.
- `--clear-required-cookies` is useful before a fresh get-cookie run when the browser still holds the old required cookies.
- Retry behavior depends on the shape and location of the error JSON file.
- The most useful operational artifact for flaky runs is usually `axis-cookies.log` inside the latest timestamped output directory.
