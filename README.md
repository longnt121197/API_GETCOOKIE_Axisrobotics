# API_GETCOOKIE_Axisrobotics

Batch script to open GPM Login profiles, attach through Chrome DevTools Protocol, visit Axis Robotics Hub, and export the cookie header for the target session.

## Setup

```powershell
npm.cmd install
```

## Usage

Recommended on Windows:

```powershell
.\run-axis-cookies.cmd
```

Open `GPMLogin` before starting the batch. If GPM is closed or its local API is not ready, the script now stops with a clear error telling the user to open GPM first.

Retry only failed profiles from the default error file:

```powershell
.\retry-axis-cookies.cmd
```

If cookies are missing, the script can now unlock OKX and run the wallet-connect flow automatically.
Preferred password setup:

```powershell
$env:OKX_PASSWORD="your-wallet-password"
.\run-axis-cookies.cmd
```

If `OKX_PASSWORD` is not set, the interactive prompt can collect the password up front.

If you leave `JSON output` or `TXT output` blank, the files are created in the main app folder:

- when running with `node`: the current working folder
- when running as a packaged `.exe`: the folder that contains the `.exe`

You can still pass extra options when needed:

```powershell
.\run-axis-cookies.cmd --start-index 20 --end-index 25 --concurrency 3
.\retry-axis-cookies.cmd --concurrency 2 --output axis-cookies-retry.json
```

Or use Node directly:

```powershell
node scripts/get-axis-cookies-batch.mjs --limit 200 --sort 2 --output axis-cookies.json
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

Useful options:

- `--limit <number>`: number of profiles to process. Default `200`.
- `--concurrency <number>`: number of profiles to process in parallel. Default `1`.
- `--error-output <path>`: failed-profile JSON path. Default derives from `--output`.
- `--start-index <number>`: 1-based start index in the sorted profile list. Default `1`.
- `--end-index <number>`: 1-based end index in the sorted profile list. Default `200`.
- `--sort <0|1|2|3>`: GPM sort mode. Default `2` (`Ten A-Z`).
- `--output <path>`: JSON output path. Default `axis-cookies.json`.
- `--txt-output <path>`: TXT output path. Default derives from `--output` (for example `axis-cookies.txt`).
- `--timeout-ms <number>`: cookie wait timeout per profile. Default `180000`.
- `--target-url <url>`: page to open before reading cookies. Default `https://hub.axisrobotics.ai/?tab=hub`.
- `--api-base <url>`: GPM local API base URL. Default `http://127.0.0.1:19995`.
- `--retry-errors-from <path>`: rerun failed profiles from a previous error file.
- `--okx-password <text>`: OKX wallet password. Prefer `OKX_PASSWORD` env instead.
- `--keep-open`: do not close the profile after processing.
- `--interactive`: prompt for the run settings.

`--limit` and `--start-index/--end-index` are mutually exclusive.

The script writes:

- a JSON file with full per-profile status
- a TXT file where each successful cookie header is stored on its own line
- an error JSON file that contains only failed profiles and can be used for reruns
- a detailed `axis-cookies.log` file inside the per-run output folder with wallet/popup trace lines

If you run without flags, the prompt now asks for:

- start index
- end index
- JSON output
- TXT output
- concurrency
- OKX wallet password (optional)

Interactive mode defaults to closing the profile after each run. Use `--keep-open` only when you explicitly want to keep profiles open.

When `--concurrency` is greater than `1`, profiles still open in parallel, but the OKX unlock/connect popup flow is now handled one profile at a time to avoid missed wallet actions on slower machines.

## Output shape

The script writes a JSON array like:

```json
[
  {
    "index": 1,
    "profileId": "uuid",
    "profileName": "name",
    "status": "success",
    "cookieHeader": "privy-session=...; axis_session=...; privy-token=..."
  },
  {
    "index": 2,
    "profileId": "uuid2",
    "profileName": "name2",
    "status": "error",
    "error": "Missing axis_session after timeout"
  }
]
```
