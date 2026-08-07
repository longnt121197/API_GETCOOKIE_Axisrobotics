import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, parse } from "node:path";
import process from "node:process";

const DEFAULTS = {
  concurrency: 5,
  endpoint: "https://privy.axisrobotics.ai/api/v1/sessions",
  input: "",
  output: "axis-wallet-addresses-from-cookies.csv",
  privyAppId: "cmk2gapal06wql50e1lvvbtp8",
  privyCaId: "",
  timeoutMs: 30_000,
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
};
const REQUIRED_PRIVY_SESSION_COOKIE_NAMES = [
  "privy-session",
  "privy-token",
  "privy-access-token",
  "privy-refresh-token",
];

function parseArgs(argv) {
  const options = { ...DEFAULTS };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    switch (arg) {
      case "--input":
        options.input = requireValue(argv[++index], "--input");
        break;
      case "--output":
        options.output = requireValue(argv[++index], "--output");
        break;
      case "--concurrency":
        options.concurrency = parsePositiveInteger(argv[++index], "--concurrency");
        break;
      case "--timeout-ms":
        options.timeoutMs = parsePositiveInteger(argv[++index], "--timeout-ms");
        break;
      case "--endpoint":
        options.endpoint = requireValue(argv[++index], "--endpoint");
        break;
      case "--privy-app-id":
        options.privyAppId = requireValue(argv[++index], "--privy-app-id");
        break;
      case "--privy-ca-id":
        options.privyCaId = requireValue(argv[++index], "--privy-ca-id");
        break;
      case "--user-agent":
        options.userAgent = requireValue(argv[++index], "--user-agent");
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!options.input) {
    throw new Error("Missing --input <cookie CSV, JSON, or TXT file>");
  }

  return options;
}

function printHelp() {
  process.stdout.write(`
Usage:
  node scripts/get-axis-wallet-addresses-from-cookies.mjs --input <file> [options]

Options:
  --input <path>         Cookie CSV, JSON, or TXT file
  --output <path>        Output CSV path. Default: ${DEFAULTS.output}
  --concurrency <n>      Parallel Privy requests. Default: ${DEFAULTS.concurrency}
  --timeout-ms <n>       Timeout for each request. Default: ${DEFAULTS.timeoutMs}
  --endpoint <url>       Privy sessions endpoint. Default: ${DEFAULTS.endpoint}
  --privy-app-id <id>    Override the Axis Privy app ID
  --privy-ca-id <id>     Optional Privy client analytics ID
  --user-agent <text>    Override the browser User-Agent sent to Privy
  --help, -h             Show this help

The output address is the Ethereum embedded Privy wallet, not the injected OKX wallet.
The cookie must include privy-session, privy-token, privy-access-token, and privy-refresh-token.
`.trimStart());
}

function requireValue(value, flagName) {
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return value;
}

function parsePositiveInteger(value, flagName) {
  const parsed = Number.parseInt(requireValue(value, flagName), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flagName} must be a positive integer`);
  }
  return parsed;
}

function getAppBaseDir() {
  if (process.argv0 && process.argv0.toLowerCase().includes("node")) {
    return process.cwd();
  }
  return dirname(process.execPath);
}

function resolveAppPath(filePath) {
  return isAbsolute(filePath) ? filePath : join(getAppBaseDir(), filePath);
}

function normalizeHeader(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

export function parseCsv(content) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];

    if (quoted) {
      if (character === '"' && content[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n") {
      row.push(field.replace(/\r$/u, ""));
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }

  row.push(field.replace(/\r$/u, ""));
  if (row.some((value) => value !== "")) rows.push(row);
  return rows;
}

function parseJsonCookieRows(content) {
  const parsed = JSON.parse(content);
  const values = Array.isArray(parsed) ? parsed : parsed.results;
  if (!Array.isArray(values)) {
    throw new Error("JSON input must be an array or contain a results array");
  }

  return values.map((value, index) => ({
    cookieHeader: value.cookieHeader ?? value.cookie ?? value.Cookie ?? "",
    profile: value.profileName ?? value.profile ?? value.Profile ?? `Row ${index + 1}`,
  }));
}

function parseCsvCookieRows(content) {
  const rows = parseCsv(content.replace(/^\uFEFF/u, ""));
  if (rows.length < 2) {
    throw new Error("CSV input has no data rows");
  }

  const headers = rows[0].map(normalizeHeader);
  const cookieIndex = headers.findIndex((header) => ["cookie", "cookieheader"].includes(header));
  const profileIndex = headers.findIndex((header) => ["profile", "profilename", "name"].includes(header));
  if (cookieIndex < 0) {
    throw new Error("CSV input must contain a Cookie or cookieHeader column");
  }

  return rows.slice(1).map((row, index) => ({
    cookieHeader: row[cookieIndex] ?? "",
    profile: profileIndex >= 0 ? row[profileIndex] : `Row ${index + 1}`,
  }));
}

function parseTxtCookieRows(content) {
  return content
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((cookieHeader, index) => ({
      cookieHeader,
      profile: `Row ${index + 1}`,
    }));
}

export function parseCookieInput(content, filePath = "input.txt") {
  const trimmed = content.trimStart();
  const extension = extname(filePath).toLowerCase();
  let rows;

  if (extension === ".json" || trimmed.startsWith("[") || trimmed.startsWith("{")) {
    rows = parseJsonCookieRows(content);
  } else if (extension === ".csv") {
    rows = parseCsvCookieRows(content);
  } else {
    rows = parseTxtCookieRows(content);
  }

  const usableRows = rows
    .map((row, index) => ({
      cookieHeader: String(row.cookieHeader ?? "").trim().replace(/^cookie\s*:\s*/iu, ""),
      profile: String(row.profile ?? "").trim() || `Row ${index + 1}`,
    }))
    .filter((row) => row.cookieHeader);

  if (usableRows.length === 0) {
    throw new Error("Input file does not contain any cookie rows");
  }
  return usableRows;
}

export function extractCookieValue(cookieHeader, cookieName) {
  if (/[\r\n]/u.test(cookieHeader)) {
    throw new Error("Cookie contains an invalid line break");
  }

  for (const part of cookieHeader.split(";")) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex < 0) continue;
    const name = part.slice(0, separatorIndex).trim();
    if (name === cookieName) {
      return part.slice(separatorIndex + 1).trim();
    }
  }
  return "";
}

function isEthereumAddress(value) {
  return /^0x[a-fA-F0-9]{40}$/u.test(String(value ?? ""));
}

export function selectPrivyEmbeddedEthereumWallet(session) {
  const accounts = session?.user?.linked_accounts;
  if (!Array.isArray(accounts)) {
    throw new Error("Privy response does not contain user.linked_accounts");
  }

  const embeddedWallets = accounts.filter((account) => (
    account?.type === "wallet"
    && account?.chain_type === "ethereum"
    && account?.connector_type === "embedded"
    && (account?.wallet_client_type === "privy" || account?.wallet_client === "privy")
    && isEthereumAddress(account?.address)
  ));

  const wallet = embeddedWallets.find((account) => account.chain_id === "eip155:1")
    ?? embeddedWallets.find((account) => account.wallet_index === 0)
    ?? embeddedWallets[0];

  if (!wallet) {
    throw new Error("No Ethereum embedded Privy wallet found in linked_accounts");
  }
  return wallet;
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function conciseResponseText(text) {
  return text.replace(/\s+/gu, " ").trim().slice(0, 300);
}

export async function requestPrivySession(cookieHeader, options = {}) {
  const endpoint = options.endpoint ?? DEFAULTS.endpoint;
  const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
  const missingCookieNames = REQUIRED_PRIVY_SESSION_COOKIE_NAMES.filter((name) => (
    !extractCookieValue(cookieHeader, name)
  ));
  if (missingCookieNames.length > 0) {
    throw new Error(
      `Cookie is not ready for the Privy sessions request. Missing: ${missingCookieNames.join(", ")}`,
    );
  }
  const privyToken = extractCookieValue(cookieHeader, "privy-token");

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers = {
        accept: "application/json",
        authorization: `Bearer ${privyToken}`,
        "content-type": "application/json",
        cookie: cookieHeader,
        origin: "https://hub.axisrobotics.ai",
        "privy-app-id": options.privyAppId ?? DEFAULTS.privyAppId,
        "privy-client": "react-auth:3.22.2",
        referer: "https://hub.axisrobotics.ai/",
        "user-agent": options.userAgent ?? DEFAULTS.userAgent,
      };
      const privyCaId = options.privyCaId ?? DEFAULTS.privyCaId;
      if (privyCaId) headers["privy-ca-id"] = privyCaId;

      const response = await fetch(endpoint, {
        body: JSON.stringify({ refresh_token: "deprecated" }),
        headers,
        method: "POST",
        redirect: "error",
        signal: controller.signal,
      });

      const text = await response.text();
      if (response.ok) {
        try {
          return JSON.parse(text);
        } catch {
          throw new Error("Privy returned an invalid JSON response");
        }
      }

      const detail = conciseResponseText(text);
      const error = new Error(`Privy HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      if (response.status !== 429 && response.status < 500) {
        throw error;
      }
      lastError = error;
    } catch (error) {
      if (error?.name === "AbortError") {
        lastError = new Error(`Privy request timed out after ${timeoutMs}ms`);
      } else {
        lastError = error;
        if (/^Privy HTTP 4(?!29)/u.test(error?.message ?? "")) throw error;
      }
    } finally {
      clearTimeout(timeout);
    }

    if (attempt < 3) await delay(attempt * 1_000);
  }

  throw lastError ?? new Error("Privy request failed");
}

async function mapConcurrent(items, concurrency, handler, onResult) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await handler(items[index], index);
      await onResult(results.filter(Boolean));
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker(),
  ));
  return results;
}

function csvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function buildOutputCsv(results) {
  const lines = [
    ["Profile", "Privy embedded wallet address"].map(csvCell).join(","),
    ...results
      .filter((result) => result.status === "success")
      .map((result) => [result.profile, result.address].map(csvCell).join(",")),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function deriveOutputPaths(outputPath, timestamp = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = [
    pad(timestamp.getDate()),
    pad(timestamp.getMonth() + 1),
    timestamp.getFullYear(),
    pad(timestamp.getHours()),
    pad(timestamp.getMinutes()),
  ].join("-");
  const resolvedOutput = resolveAppPath(outputPath);
  const outputInfo = parse(resolvedOutput);
  const runDir = join(outputInfo.dir, `axis-wallet-addresses-from-cookies-${stamp}`);
  return {
    csv: join(runDir, outputInfo.base),
    errors: join(runDir, "axis-wallet-addresses-from-cookies.errors.json"),
    json: join(runDir, "axis-wallet-addresses-from-cookies.json"),
    runDir,
  };
}

async function persist(paths, results) {
  const publicResults = results.map((result) => ({ ...result }));
  await Promise.all([
    writeFile(paths.csv, buildOutputCsv(publicResults), "utf8"),
    writeFile(paths.json, `${JSON.stringify(publicResults, null, 2)}\n`, "utf8"),
    writeFile(
      paths.errors,
      `${JSON.stringify(publicResults.filter((result) => result.status === "error"), null, 2)}\n`,
      "utf8",
    ),
  ]);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const inputPath = resolveAppPath(options.input);
  const paths = deriveOutputPaths(options.output);
  const content = await readFile(inputPath, "utf8");
  const rows = parseCookieInput(content, inputPath);

  await mkdir(paths.runDir, { recursive: true });
  process.stdout.write(`Input: ${inputPath}\n`);
  process.stdout.write(`Profiles: ${rows.length}; concurrency: ${options.concurrency}\n`);

  let persistQueue = Promise.resolve();
  const results = await mapConcurrent(
    rows,
    options.concurrency,
    async (row) => {
      try {
        const session = await requestPrivySession(row.cookieHeader, options);
        const wallet = selectPrivyEmbeddedEthereumWallet(session);
        process.stdout.write(`[OK] ${row.profile}: ${wallet.address}\n`);
        return {
          address: wallet.address,
          chainId: wallet.chain_id ?? null,
          profile: row.profile,
          status: "success",
          walletId: wallet.id ?? null,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[ERROR] ${row.profile}: ${message}\n`);
        return {
          error: message,
          profile: row.profile,
          status: "error",
        };
      }
    },
    async (partialResults) => {
      persistQueue = persistQueue.then(() => persist(paths, partialResults));
      await persistQueue;
    },
  );

  const successCount = results.filter((result) => result.status === "success").length;
  const errorCount = results.length - successCount;
  process.stdout.write(`Done: ${successCount} success, ${errorCount} error\n`);
  process.stdout.write(`CSV: ${paths.csv}\n`);
  process.stdout.write(`JSON: ${paths.json}\n`);
  if (errorCount > 0) process.stdout.write(`Errors: ${paths.errors}\n`);
}

const isMain = !process.argv0?.toLowerCase().includes("node")
  || process.argv[1]?.toLowerCase().endsWith("get-axis-wallet-addresses-from-cookies.mjs");

if (isMain) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Fatal: ${message}\n`);
    process.exitCode = 1;
  });
}
