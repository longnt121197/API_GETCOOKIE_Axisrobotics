---
name: axis-cookies-maintainer
description: Maintain and extend the Axis Robotics cookie batch utility. Use when Codex needs to inspect, run, debug, or modify this repo's Node and Playwright workflow for GPM Login profile selection, Axis Robotics Hub cookie extraction, OKX unlock or connect or signature popup handling, retrying failed profiles, interactive prompts, per-run JSON or TXT or log outputs, or building the Windows axis-cookies.exe release. Also use for Vietnamese requests about lay cookie Axis, retry profile loi, unlock OKX, ket noi vi, ky popup, or build exe in this project.
---

# Axis Cookies Maintainer

## Overview

Understand the repository before editing it. Treat `scripts/get-axis-cookies-batch.mjs` as the runtime source of truth and `scripts/build-axis-cookies-exe.mjs` as the packaging source of truth.

## Quick Start

- Read [references/repo-map.md](references/repo-map.md) first when you need a fast map of the repo.
- Inspect `README.md`, `package.json`, `scripts/get-axis-cookies-batch.mjs`, and `scripts/build-axis-cookies-exe.mjs` before changing behavior.
- Prefer the Windows launchers when reproducing operator workflows:
  - `.\run-axis-cookies.cmd`
  - `.\retry-axis-cookies.cmd`
  - `.\disconnect-wallet-range.bat`
- Use `node scripts/get-axis-cookies-batch.mjs --help` to confirm CLI behavior before editing flags or prompts.
- Keep the four runtime modes distinct:
  - default mode: try to get cookies, and if they are missing, unlock OKX and run wallet connect automation
  - `--clear-required-cookies`: remove the required Axis cookies from the current session, then stop
  - `--get-cookie-only`: only read cookies from the current browser session and never start OKX unlock or connect automation
  - `--disconnect-wallet`: open Axis, disconnect the connected wallet, then stop without collecting cookies

## Workflow

1. Confirm whether the task is about running batches, debugging cookie extraction, fixing OKX flow, changing outputs, or rebuilding the Windows release.
2. Trace the relevant path in `scripts/get-axis-cookies-batch.mjs`:
   - CLI and defaults: `parseArgs`, `printHelp`, `promptForMissingOptions`
   - GPM integration: `listProfiles`, `selectProfiles`, `startProfile`, `closeProfile`
   - Browser attach and cookies: `connectToBrowser`, `tryGetRequiredCookies`, `waitForCookiesWithReloads`, `clearRequiredCookiesFromCurrentSession`, `getCookieResultFromCurrentSession`, `getCookieResultWithWalletFlow`
   - Axis disconnect flow: `disconnectWalletOnAxis`, `openAxisWalletMenu`
   - Wallet flow: `ensureOkxUnlocked`, `connectWalletOnAxis`, `runOkxActionRound`
   - Outputs: `buildRunOutputPaths`, `persistResults`, `persistCookieLines`, `persistErrorResults`
3. Preserve the Windows-first workflow. The `.cmd` files and packaged `.exe` are part of the supported surface area, not just convenience wrappers.
4. Preserve the per-run output convention: each run writes into a timestamped `axis-cookies-<dd-mm-yyyy-hh-mm>` directory that contains JSON, TXT, error JSON, and `axis-cookies.log`.
5. Remember that wallet popups are intentionally serialized through `withWalletFlowLock(...)` even when `--concurrency` is greater than `1`.
6. Verify relative output-path behavior after any release or path change. `getAppBaseDir()` intentionally differs between `node` execution and packaged `.exe` execution.
7. Keep logs actionable. The operator depends on timestamped logs to diagnose GPM, popup, and cookie failures.

## Mode Semantics

- Default mode is the legacy combined behavior:
  - first try to read required cookies from the current session
  - if cookies already exist, stop there
  - if cookies are missing, continue with Axis wallet connect and OKX popup automation, then wait for cookies again
- `--get-cookie-only` is narrower than the default mode:
  - only inspect the current session for cookies
  - still allow cookie polling and page reload retries
  - do not unlock OKX
  - do not click Login, Continue with Wallet, or OKX provider buttons
  - use this when the wallet or session is already prepared and you only want to extract cookies
- `--clear-required-cookies` is a reset helper:
  - remove the required Axis cookies from the current session
  - do not disconnect the wallet
  - do not unlock OKX
  - use this before re-running the default get-cookie flow when you need to avoid stale cookies
- `--disconnect-wallet` is separate from cookie collection:
  - detect the connected wallet button on Axis
  - open the wallet dropdown
  - click `Log out` or another supported disconnect label
  - confirm the page no longer shows the connected wallet state
  - in this mode JSON output describes disconnect status and TXT output should remain empty
- `disconnect-wallet-range.bat` is the operator-friendly launcher:
  - prompt for the profile range
  - run disconnect for that range
  - if re-get is requested, prompt for the OKX password once up front
  - optionally clear stale required cookies
  - optionally call the normal get-cookie flow again for the same range

## Common Tasks

- Add or change CLI flags:
  - Update defaults, `parseArgs()`, `printHelp()`, interactive prompts, and README examples together.
- Add or change special modes:
  - Keep default mode, `--clear-required-cookies`, `--get-cookie-only`, and `--disconnect-wallet` behavior clearly separated.
- Explain `--get-cookie-only` correctly:
  - It is not a new cookie extraction algorithm.
  - It is the old cookie-reading part isolated from the old auto-connect side effects.
- Explain `--clear-required-cookies` correctly:
  - It exists to clear stale required cookies before a fresh reconnect or re-get flow.
- Change required cookies:
  - Update `REQUIRED_COOKIE_NAMES`, cookie collection helpers, and any error text that names missing cookies.
- Fix Axis disconnect flow:
  - Inspect `disconnectWalletOnAxis`, `openAxisWalletMenu`, and the connected-wallet locators.
- Fix OKX popup handling:
  - Inspect the stage helpers around `waitForOkxStage`, `getOkxVisibleActions`, `runOkxActionRound`, and `connectWalletOnAxis`.
  - Favor conservative waits and explicit logging over aggressive assumptions.
- Change output files or retry behavior:
  - Inspect `buildRunOutputPaths()`, `resolveTxtOutputPath()`, `resolveErrorOutputPath()`, and `retry-axis-cookies.cmd`.
- Build or troubleshoot the release:
  - Inspect `scripts/build-axis-cookies-exe.mjs`.
  - Verify bundling, obfuscation, SEA blob generation, `postject`, copied runtime dependencies, and generated release launchers.

## Guardrails

- Fail clearly if the GPM local API is unavailable.
- Keep retry support and per-profile error capture intact.
- Keep interactive mode working when changing defaults.
- Prefer `OKX_PASSWORD` or prompt-based secret collection instead of hardcoding credentials.
- Do not rename release artifacts or launcher assumptions without updating the corresponding `.cmd` files and docs.

## References

- Read [references/repo-map.md](references/repo-map.md) for the repo feature map, commands, and implementation landmarks.
