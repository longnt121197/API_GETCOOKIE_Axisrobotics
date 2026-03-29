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

Retry only failed profiles from the default error file:

```powershell
.\retry-axis-cookies.cmd
```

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
- `--keep-open`: do not close the profile after processing.
- `--interactive`: prompt for the run settings.

`--limit` and `--start-index/--end-index` are mutually exclusive.

The script writes:

- a JSON file with full per-profile status
- a TXT file where each successful cookie header is stored on its own line
- an error JSON file that contains only failed profiles and can be used for reruns

If you run without flags, the prompt now also asks for `Concurrency`.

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
