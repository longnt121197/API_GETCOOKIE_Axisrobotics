# API_GETCOOKIE_Axisrobotics

Batch scripts to open GPM Login profiles, attach through Chrome DevTools Protocol, and automate Axis Robotics Hub workflows for cookie export and Portfolio History task signing.

## Setup

```powershell
npm.cmd install
```

## Usage

Recommended on Windows:

```powershell
.\run-axis-cookies.cmd
```

Export only public Deposit wallet addresses by profile range with the dedicated launcher:

```powershell
.\run-axis-wallet-addresses.cmd
```

This is a separate address-only script split from the phrase-backup flow. It prepares/unlocks OKX in the same way, returns to the existing logged-in Axis session, opens `Deposit`, reads the full wallet address, and stops there. It never opens `Export private key`, never clicks `Copy Phrase` or `Copy key`, and never reads the clipboard.

Each profile must already show the Axis account/wallet icon. The result is written to a timestamped `axis-wallet-addresses-*` folder containing only `axis-wallet-addresses.csv`, `axis-wallet-addresses.errors.json`, and `axis-wallet-addresses.log`. The CSV columns are `Profile name` and `Wallet address`.

Run a specific range directly:

```powershell
.\run-axis-wallet-addresses.cmd --start-index 2 --end-index 20 --concurrency 3
```

If an Axis cookie CSV/JSON/TXT file already exists, get the embedded Privy Ethereum address directly through the Privy sessions API without opening GPM or a browser:

```powershell
.\run-axis-wallet-addresses-from-cookies.cmd
```

The script extracts `privy-token` from each cookie, sends `POST https://privy.axisrobotics.ai/api/v1/sessions` with `{"refresh_token":"deprecated"}`, and selects the `linked_accounts` wallet whose type is Ethereum + embedded + Privy (preferring `chain_id: eip155:1`). This deliberately skips the injected OKX address. A request-ready cookie CSV must also contain the HttpOnly subdomain cookies `privy-access-token` and `privy-refresh-token`; new cookie exports include them automatically when they exist in the GPM browser profile.

Prepare missing Axis login/wallet sessions and then sign all Portfolio History tasks in one run:

```powershell
.\run-axis-login-and-sign.cmd
```

This combined launcher reads `axis-cookies.env`, uses the same profile range and concurrency for both stages, and prompts only once when interactive mode is enabled. It first runs the existing cookie/login recovery flow, then starts the existing sign-history flow. See [docs/login-and-sign-flow.md](docs/login-and-sign-flow.md).

Sign all available tasks from `Portfolio -> History` with the standalone sign flow:

```powershell
.\run-axis-sign-tasks.cmd
```

Disconnect wallets by range with a clickable launcher:

```powershell
.\disconnect-wallet-range.bat
```

The launcher asks for:

- start index
- end index, default `200`
- concurrency, default `1`
- whether to run get-cookie again after disconnect
- if you choose to get cookies again, the OKX extension ID if your profile uses a non-default ID
- if you choose to get cookies again, the OKX password once up front

If you choose to get cookies again, the launcher first clears the old Axis auth cookies, then calls the normal get-cookie flow for the same range and concurrency so the script does not stop on stale cookies from the previous session.

Open `GPMLogin` before starting the batch. If GPM is closed or its local API is not ready, the script now stops with a clear error telling the user to open GPM first.

Retry only failed profiles from the default error file:

```powershell
.\retry-axis-cookies.cmd
```

Retry only partial/error profiles from the latest sign-task run:

```powershell
.\retry-axis-sign-tasks.cmd
```

If cookies are missing, the script can now unlock OKX and run the wallet-connect flow automatically.
Preferred password setup:

```powershell
$env:OKX_PASSWORD="your-wallet-password"
.\run-axis-cookies.cmd
```

If `OKX_PASSWORD` is not set, the interactive prompt can collect the password up front.

### Run config file

The cookie script automatically loads `axis-cookies.env` from the app folder before reading CLI options. This file is meant for the values normally typed into the CMD prompt; the rest stays on the script defaults.

```dotenv
AXIS_INTERACTIVE=0
AXIS_START_INDEX=1
AXIS_END_INDEX=200
AXIS_CONCURRENCY=1
OKX_EXTENSION_ID=oaonnfepgafchfeggefgljggcbeejddn
OKX_PASSWORD=your-wallet-password
```

Keep `AXIS_INTERACTIVE=0` to skip prompts. Change it to `1` only when you want the script to ask again.

CLI options still override the ENV file when both are provided. To use another config file:

```powershell
.\run-axis-cookies.cmd --env-file my-run.env
```

If your OKX Wallet extension ID is different from the default, set it before running:

```powershell
$env:OKX_EXTENSION_ID="your-okx-extension-id"
.\run-axis-cookies.cmd
```

You can also pass it directly with `--okx-extension-id`. The option accepts either the raw 32-character extension ID or a `chrome-extension://...` URL.

Two focused modes are also available now:

- `--clear-required-cookies`: remove the current Axis auth cookies from the session and stop
- `--disconnect-wallet`: only open Axis and disconnect the currently connected wallet
- `--export-wallet-addresses`: connect OKX when needed, open `Deposit`, read the public deposit wallet address, and write an Excel-compatible CSV
- `--get-cookie-only`: only read cookies from the current session and skip OKX unlock/connect automation
- `--open-wallet-export`: open the connected wallet menu, click `Deposit`, click `Export private key`, then pause on the Privy export modal for manual handling

For the current Axis -> OKX connect-wallet sequence, see [docs/connect-wallet-flow.md](docs/connect-wallet-flow.md).
For the standalone `Portfolio -> History -> Sign` sequence, see [docs/sign-history-flow.md](docs/sign-history-flow.md).

### Get cookies and back up phrases in one run

Use the combined launcher when you need both outputs:

```powershell
.\run-axis-cookies-and-backup-phrases.cmd --start-index 2 --end-index 20 --concurrency 3
```

Each GPM profile is opened once. The script gets the Axis cookies first; if the cookies/login are missing, it unlocks and connects OKX once. It then reuses that same browser profile and Axis session to open `Deposit` -> `Export private key` -> `Copy Phrase`. It does not run the separate phrase-only OKX preparation step, so OKX is not opened a second time. If valid cookies already exist, the combined flow skips opening OKX completely.

The timestamped `axis-cookies-and-phrases-*` folder contains:

- `axis-cookies.csv`: `Profile name` and `Cookie`
- `axis-wallet-phrases.csv`: `Profile name` and `Phrase`
- `axis-wallet-addresses.csv`: `Profile name` and `Wallet address`
- `axis-wallet-phrases.errors.json`: profiles that need retry
- `axis-cookies-and-phrases.log`: operational logs without phrase values

Retry failed combined profiles with:

```powershell
.\retry-axis-cookies-and-backup-phrases.cmd
```

### Backup wallet phrases for logged-in profiles

Use the dedicated phrase-only launcher. Each profile must already show the Axis account/wallet icon. Before opening Axis, the script reuses the normal OKX preparation flow to open the configured OKX extension and unlock it when needed, then returns to Axis, opens the account menu, clicks `Deposit`, reads and validates the full Deposit wallet address, clicks `Export private key`, and clicks `Copy Phrase`. It does not click `Copy key`, does not auto-login to Axis, and does not print phrase values to the console or log. The OKX extension ID and password come from `OKX_EXTENSION_ID` and `OKX_PASSWORD` in `axis-cookies.env`; if the wallet is locked and no password is configured, the launcher prompts securely.

```powershell
.\run-axis-backup-phrases.cmd --start-index 2 --end-index 20 --concurrency 3
```

The result is stored locally in a timestamped `axis-wallet-phrases-*` folder. `axis-wallet-phrases.csv` contains `Profile name` and `Phrase`; the separate `axis-wallet-addresses.csv` contains `Profile name` and `Wallet address`. Failed profiles are written to a separate JSON file without phrase values and can be retried with:

```powershell
.\retry-axis-backup-phrases.cmd
```

Phrase backups are plaintext secrets. Keep the output folder offline and do not upload or commit it. The generated folder is ignored by Git.

Profile preparation and Deposit address extraction run in parallel. OKX preparation is serialized through a shared lock so concurrent profiles cannot compete for the password prompt or extension window. After opening `Export private key`, the script waits up to 10 seconds for `Copy Phrase`. If the button does not appear, it reloads Axis, reopens `Deposit`, and retries the export once. After each recovery reload, the script waits 10 seconds and checks the wallet icon once; if it is still missing, it waits another 15 seconds and checks again, then waits another 20 seconds for the final check. Only after all three checks fail does it move to the second reload, with a 5-second pause before that reload. It reports an error only when all three checks fail after both reload attempts. `Copy Phrase -> read clipboard -> clear clipboard` is protected by one shared lock, so phrase values cannot cross between profiles. CSV writes are also serialized. The recommended and default concurrency is `3`; lower it to `1` on a slow machine.

Current live get-cookie behavior is layered:

- wait for Axis login readiness after `/login`
- recover empty Privy chooser states across multiple retries
- prefer `Last used`, then retry explicit `OKX Wallet`
- retry the full connect cycle if one chooser/provider cycle still does not produce OKX
- keep waiting and reloading for cookies when only `privy-session` and `privy-token` are present and `axis_session` is still missing
- if a batch fails on `connect ECONNREFUSED` while attaching to GPM/CDP, prefer `.\retry-axis-cookies.cmd` before changing wallet logic

If you leave `JSON output` or `TXT output` blank, the files are created in the main app folder:

- when running with `node`: the current working folder
- when running as a packaged `.exe`: the folder that contains the `.exe`

The standalone sign-history flow prepares OKX but still requires an existing Axis session:

- Axis must already be logged in
- wallet/session must already be connected and ready
- before opening Axis, the script opens/unlocks OKX using `OKX_EXTENSION_ID` and `OKX_PASSWORD` from `axis-cookies.env`
- the script does not reconnect the Axis wallet or recover Axis login

You can still pass extra options when needed:

```powershell
.\run-axis-cookies.cmd --start-index 20 --end-index 25 --concurrency 3
.\retry-axis-cookies.cmd --concurrency 2 --output axis-cookies-retry.json
.\run-axis-cookies.cmd --disconnect-wallet --start-index 1 --end-index 5
.\run-axis-cookies.cmd --export-wallet-addresses --start-index 1 --end-index 5
.\run-axis-cookies.cmd --get-cookie-only --start-index 1 --end-index 5
.\run-axis-cookies.cmd --open-wallet-export --start-index 1 --end-index 1
.\run-axis-cookies.cmd --okx-extension-id your-okx-extension-id --start-index 1 --end-index 5
.\disconnect-wallet-range.bat
.\run-axis-sign-tasks.cmd --start-index 1 --end-index 5
.\run-axis-login-and-sign.cmd --start-index 1 --end-index 5 --concurrency 1
.\retry-axis-sign-tasks.cmd --concurrency 2
```

Or use Node directly:

```powershell
node scripts/get-axis-cookies-batch.mjs --limit 200 --sort 2 --output axis-cookies.json
node scripts/sign-axis-history-batch.mjs --start-index 1 --end-index 5 --output axis-sign-tasks.json
```

Run with prompts:

```powershell
node scripts/get-axis-cookies-batch.mjs
```

Run a specific range:

```powershell
node scripts/get-axis-cookies-batch.mjs --start-index 20 --end-index 25 --sort 2 --output axis-cookies.json
```

Re-run only failed profiles from a previous run:

```powershell
node scripts/get-axis-cookies-batch.mjs --retry-errors-from axis-cookies.errors.json --concurrency 2 --output axis-cookies-retry.json
```

Disconnect only:

```powershell
node scripts/get-axis-cookies-batch.mjs --disconnect-wallet --start-index 1 --end-index 5
```

Clear only the current Axis auth cookies from the session:

```powershell
node scripts/get-axis-cookies-batch.mjs --clear-required-cookies --start-index 1 --end-index 5
```

Get cookies only from the current session:

```powershell
node scripts/get-axis-cookies-batch.mjs --get-cookie-only --start-index 1 --end-index 5 --output axis-cookies.json
```

Export public deposit wallet addresses to CSV:

```powershell
node scripts/get-axis-cookies-batch.mjs --export-wallet-addresses --start-index 1 --end-index 5 --wallet-address-csv-output public-wallets.csv
```

Request embedded Privy wallet addresses from an existing cookie CSV:

```powershell
node scripts/get-axis-wallet-addresses-from-cookies.mjs --input axis-cookies-05-08-2026-19-21\axis-cookies.csv --concurrency 5
```

Accepted inputs are the generated CSV (`Profile name`, `Cookie`), the normal JSON results containing `cookieHeader`, or a TXT file with one cookie per line. Each cookie row must contain `privy-session`, `privy-token`, `privy-access-token`, and `privy-refresh-token`. Outputs are written to a timestamped `axis-wallet-addresses-from-cookies-*` folder. Cookie/token values are never copied into its CSV or JSON output.

Open the wallet export screen for manual copy:

```powershell
node scripts/get-axis-cookies-batch.mjs --open-wallet-export --start-index 1 --end-index 1
```

Sign tasks from Portfolio history:

```powershell
node scripts/sign-axis-history-batch.mjs --start-index 1 --end-index 5 --output axis-sign-tasks.json
```

Retry only partial/error sign-task profiles from a previous run:

```powershell
node scripts/sign-axis-history-batch.mjs --retry-errors-from axis-sign-tasks.errors.json --concurrency 2 --output axis-sign-tasks-retry.json
```

Useful options:

- `--limit <number>`: number of profiles to process. Default `200`.
- `--concurrency <number>`: number of profiles to process in parallel. Default `1`.
- `--clear-required-cookies`: clear the current Axis auth cookies from the session, then stop.
- `--disconnect-wallet`: disconnect the currently connected wallet on Axis, then stop.
- `--error-output <path>`: failed-profile JSON path. Default derives from `--output`.
- `--export-wallet-addresses`: connect the Axis wallet through OKX when needed, then export the public Deposit wallet address to CSV.
- `--get-cookie-only`: only read cookies from the current session. Skip OKX unlock/connect flow.
- `--open-wallet-export`: click through `Deposit` -> `Export private key`, wait on the export modal, and let you copy manually in the browser.
- `--start-index <number>`: 1-based start index in the sorted profile list. Default `1`.
- `--end-index <number>`: 1-based end index in the sorted profile list. Default `200`.
- `--sort <0|1|2|3>`: GPM sort mode. Default `2` (`Ten A-Z`).
- `--output <path>`: JSON output path. Default `axis-cookies.json`.
- `--txt-output <path>`: TXT output path. Default derives from `--output` (for example `axis-cookies.txt`).
- `--wallet-address-csv-output <path>`: CSV output path for `--export-wallet-addresses`. Default derives from `--output`.
- `--timeout-ms <number>`: cookie wait timeout per profile. Default `180000`.
- `--target-url <url>`: page to open before reading cookies. Default `https://hub.axisrobotics.ai/?tab=hub`.
- `--api-base <url>`: GPM local API base URL. Default `http://127.0.0.1:19995`.
- `--env-file <path>`: ENV config file path. Default `axis-cookies.env`.
- `--skip-env-file`: skip reloading an ENV file and use only the inherited environment plus CLI flags. The combined launcher uses this internally after loading config once.
- `--retry-errors-from <path>`: rerun failed profiles from a previous error file.
- `--okx-extension-id <id>`: OKX Wallet extension ID. Prefer `OKX_EXTENSION_ID` env if you use a non-default OKX extension.
- `--okx-password <text>`: OKX wallet password. Prefer `OKX_PASSWORD` env instead.
- `--keep-open`: do not close the profile after processing.
- `--interactive`: prompt for the run settings.

`--limit` and `--start-index/--end-index` are mutually exclusive.
Use only one special mode at a time: `--clear-required-cookies`, `--disconnect-wallet`, `--export-wallet-addresses`, `--get-cookie-only`, or `--open-wallet-export`.

The script writes:

- a JSON file with full per-profile status
- a TXT file where each successful cookie header is stored on its own line
- an error JSON file that contains only failed profiles and can be used for reruns
- a detailed `axis-cookies.log` file inside the per-run output folder with wallet/popup trace lines

In `--disconnect-wallet` mode, the JSON result contains disconnect status fields instead of `cookieHeader`, and the TXT file stays empty.
In `--clear-required-cookies` mode, the JSON result contains cleared-cookie details instead of `cookieHeader`, and the TXT file stays empty.
In `--export-wallet-addresses` mode, the JSON result contains `publicWalletAddress` and `walletConnectedAutomatically`. The CSV opens directly in Excel with two columns: `Profile` and `Public wallet address`. Only successfully captured addresses are written to the CSV; failed profiles remain in the error JSON for retry.
The exported `cookieHeader` is valid for Axis when all three Axis auth cookies are present: `privy-session`, `privy-token`, and `axis_session`. The exporter also includes `privy-access-token` and `privy-refresh-token` from `privy.axisrobotics.ai` when available; JSON field `privyRequestReady` tells whether the row is ready for the Privy sessions request.

If you run without flags, the prompt now asks for:

- start index
- end index
- JSON output
- TXT output
- concurrency
- OKX extension ID
- OKX wallet password (optional)

Interactive mode defaults to closing the profile after each run. Use `--keep-open` only when you explicitly want to keep profiles open.

When `--concurrency` is greater than `1`, profiles still open in parallel, but the OKX unlock/connect popup flow is now handled one profile at a time to avoid missed wallet actions on slower machines.

## Base ETH Gas Sender

`run-axis-send-gas.cmd` opens the GPM source profiles `11, 21, 31, ..., 191` and maps each one to ten independent recipient addresses in `walletAddress.xlsx`:

- source profile `11` sends to Excel profiles `11..20`
- source profile `21` sends to Excel profiles `21..30`
- source profile `191` sends to Excel profiles `191..200`

The fixed default amount is `0.00007 ETH` per recipient. The tool opens the configured OKX route `notification.html#/send/20800/edit`, enters the address, clicks `Next`, enters the amount, clicks the first `Confirm`, then verifies `Base`, the exact recipient address, and the exact ETH amount before the last `Confirm`.

Safety behavior:

- dry-run is the default; it reads and validates Excel without opening GPM or sending funds
- `--execute` is required for real transactions and asks you to type `SEND`
- every result is persisted before the final confirmation is clicked
- if the state becomes uncertain after the last confirmation, the batch stops, keeps that profile open, and writes `axis-gas.manual-check.json`
- `--resume-from <result.json>` skips submitted or manual-check transactions instead of risking a duplicate send

Useful commands:

```powershell
.\run-axis-send-gas.cmd
.\run-axis-send-gas.cmd --source-index 11 --target-profile 11
.\run-axis-send-gas.cmd --source-index 11 --target-profile 11 --execute
.\run-axis-send-gas.cmd --execute
```

Copy `axis-gas.env.example` to `axis-gas.env` and set the OKX password there. Useful options are `--amount`, `--excel`, `--source-index`, `--target-profile`, `--target-limit`, `--resume-from`, `--keep-open`, and `--yes`.

Each run creates `axis-gas-results-<timestamp>` containing the full result JSON, `axis-gas.errors.json`, `axis-gas.manual-check.json`, screenshots for failures, and `axis-gas.log`.

## Sign-History Flow

The standalone sign-history script writes:

- a JSON file with full per-profile and per-task status
- an error JSON file that contains only `partial` or `error` profiles and can be used for reruns
- a detailed `axis-sign-tasks.log` file inside the per-run output folder

Useful sign-task options:

- `--limit <number>`: number of profiles to process. Default `200`.
- `--concurrency <number>`: number of profiles to process in parallel. Default `1`.
- `--error-output <path>`: partial/error profile JSON path. Default derives from `--output`.
- `--env-file <path>`: ENV config containing the OKX extension ID/password. Default `axis-cookies.env`.
- `--start-index <number>`: 1-based start index in the sorted profile list. Default `1`.
- `--end-index <number>`: 1-based end index in the sorted profile list. Default `200`.
- `--output <path>`: JSON output path. Default `axis-sign-tasks.json`.
- `--timeout-ms <number>`: recovery/navigation timeout per profile. Default `45000`.
- `--target-url <url>`: page to open before signing. Default `https://hub.axisrobotics.ai/?tab=portfolio`.
- `--api-base <url>`: GPM local API base URL. The standalone sign script auto-detects the current port from GPMLogin's `api_port.dat`, then falls back to `http://127.0.0.1:19995`; an explicit value overrides detection.
- `--okx-extension-id <id>`: override the OKX Wallet extension ID.
- `--okx-password <text>`: override the OKX password; prefer `OKX_PASSWORD` in the ENV file.
- `--retry-errors-from <path>`: rerun partial/error profiles from a previous error file.
- `--keep-open`: do not close the profile after processing.
- `--interactive`: prompt for the run settings.

The sign-history script:

- opens/unlocks OKX before navigating to Axis, reusing the existing wallet preparation helper
- opens `Portfolio -> History`
- if `History` or its table is missing because the page is blank/lagging, waits up to 20 seconds per attempt and reloads the page up to 3 times before reporting the original error
- when History shows `Request failed (status code: 429)`, switches to `Points`, waits a random 3-5 seconds, and retries `History` up to 5 times; if it still fails, reloads the page and tries once more
- skips rows already marked `Signed`
- recognizes the current `axis-list-item` History rows and both `Sign` and `Retry` actions
- signs all remaining rows across every page
- waits up to `10s` for `Approve transaction`
- waits until `Approve` is enabled, observes the `Loading...` stage, then waits for `Transaction complete!` and clicks `All Done`
- defers a failed task until 3 other task attempts have run; if no `Sign` task remains, waits 5 seconds before `Retry`
- reloads and returns to the same history page when row recovery is needed
- retries each task up to `3` times
- treats the task as success only when the row changes to `Signed`
- treats insufficient gas as terminal for that profile and writes it to the insufficient-gas TXT output

The sign-history script creates a per-run folder named `axis-sign-tasks-<dd-mm-yyyy-hh-mm>` that contains:

- `axis-sign-tasks.json`
- `axis-sign-tasks.errors.json`
- `axis-sign-tasks.log`

If `History` is missing, its table does not load, or the page temporarily falls back to `Log in`/`Continue with Wallet`, the script reloads up to 3 times. Only after all retries fail does it report `history_tab_missing`, `history_table_missing`, or `session_not_ready`; it still does not perform Axis login or reconnect the Axis wallet.

## Output shape

The script writes a JSON array like:

```json
[
  {
    "index": 1,
    "profileId": "uuid",
    "profileName": "name",
    "status": "success",
    "cookieHeader": "privy-session=...; privy-token=...; axis_session=..."
  },
  {
    "index": 2,
    "profileId": "uuid2",
    "profileName": "name2",
    "status": "error",
    "error": "Missing required auth cookies after timeout: privy-token"
  }
]
```
