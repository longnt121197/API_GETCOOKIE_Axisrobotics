import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import {
  assertGpmApiReady,
  closeProfile,
  configureLogger,
  connectToBrowser,
  DEFAULT_OKX_EXTENSION_ID,
  delay,
  ensureOkxUnlocked,
  getCookieResultWithWalletFlow,
  getOrCreatePage,
  hasAxisConnectedWallet,
  listProfiles,
  normalizeRemoteDebuggingAddress,
  normalizeOkxExtensionId,
  openAxisDepositModal,
  shortPause,
  startProfile,
  waitForAnyLocator,
  waitForAxisConnectedWalletWithReloads,
} from "./axis-login.mjs";
import { loadEnvConfig } from "./env-config.mjs";

const VALID_PHRASE_WORD_COUNTS = new Set([12, 15, 18, 21, 24]);
const COPY_PHRASE_WAIT_TIMEOUT_MS = 10_000;
const COPY_PHRASE_MAX_ATTEMPTS = 2;
const PHRASE_RETRY_WALLET_RELOAD_ATTEMPTS = 2;
const PHRASE_RETRY_WALLET_CHECK_DELAYS_MS = [10_000, 15_000, 20_000];
const PHRASE_RETRY_WALLET_RELOAD_PAUSE_MS = 5_000;

class CopyPhraseButtonTimeoutError extends Error {
  constructor() {
    super(`Timed out after ${COPY_PHRASE_WAIT_TIMEOUT_MS}ms waiting for the Copy Phrase button in the wallet export modal`);
    this.name = "CopyPhraseButtonTimeoutError";
  }
}

const DEFAULTS = {
  apiBase: "http://127.0.0.1:19995",
  concurrency: 3,
  cookieOutput: "axis-cookies.csv",
  endIndex: 200,
  errorOutput: "",
  limit: 200,
  output: "axis-wallet-phrases.csv",
  sort: 2,
  startIndex: 1,
  targetUrl: "https://hub.axisrobotics.ai/",
  timeoutMs: 45_000,
  walletOutput: "axis-wallet-addresses.csv",
};

const LOG_STATE = {
  filePath: "",
  pendingWrite: Promise.resolve(),
};

const CLIPBOARD_LOCK = { tail: Promise.resolve() };
const OKX_WALLET_LOCK = { tail: Promise.resolve() };
const PERSIST_LOCK = { tail: Promise.resolve() };

function hasEnvValue(name) {
  return process.env[name] !== undefined && process.env[name] !== "";
}

function getEnvString(name, defaultValue) {
  return hasEnvValue(name) ? process.env[name] : defaultValue;
}

function requiredValue(value, flagName) {
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return value;
}

function positiveInteger(value, flagName) {
  const parsed = Number.parseInt(requiredValue(value, flagName), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flagName} must be a positive integer`);
  }
  return parsed;
}

function getEnvPositiveInteger(name, defaultValue) {
  return hasEnvValue(name) ? positiveInteger(process.env[name], name) : defaultValue;
}

function getEnvInteger(name, defaultValue) {
  if (!hasEnvValue(name)) {
    return defaultValue;
  }
  const value = Number.parseInt(process.env[name], 10);
  if (!Number.isInteger(value)) {
    throw new Error(`${name} must be an integer`);
  }
  return value;
}

function getEnvBoolean(name, defaultValue) {
  if (!hasEnvValue(name)) {
    return defaultValue;
  }
  const value = process.env[name].trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(value)) {
    return true;
  }
  if (["0", "false", "no", "n", "off"].includes(value)) {
    return false;
  }
  throw new Error(`Invalid boolean for ${name}: ${process.env[name]}`);
}

function parseArgs(argv) {
  const userArgv = argv.filter((argument) => argument !== "--include-cookies");
  const hasEnvLimit = hasEnvValue("AXIS_LIMIT");
  const hasEnvRange = hasEnvValue("AXIS_START_INDEX") || hasEnvValue("AXIS_END_INDEX");
  let hasCliLimit = false;
  let hasCliRange = false;

  const options = {
    apiBase: getEnvString("AXIS_API_BASE", DEFAULTS.apiBase).replace(/\/$/u, ""),
    concurrency: getEnvPositiveInteger("AXIS_CONCURRENCY", DEFAULTS.concurrency),
    cookieOutput: getEnvString("AXIS_COOKIE_CSV_OUTPUT", DEFAULTS.cookieOutput),
    endIndex: getEnvPositiveInteger("AXIS_END_INDEX", DEFAULTS.endIndex),
    envFile: "",
    errorOutput: getEnvString("AXIS_ERROR_OUTPUT", DEFAULTS.errorOutput),
    hasExplicitLimit: hasEnvLimit,
    hasExplicitRange: hasEnvRange,
    interactive: getEnvBoolean("AXIS_INTERACTIVE", userArgv.length === 0),
    includeCookies: getEnvBoolean("AXIS_INCLUDE_COOKIES", false),
    keepOpen: getEnvBoolean("AXIS_KEEP_OPEN", false),
    limit: getEnvPositiveInteger("AXIS_LIMIT", DEFAULTS.limit),
    okxExtensionId: normalizeOkxExtensionId(getEnvString("OKX_EXTENSION_ID", DEFAULT_OKX_EXTENSION_ID)),
    okxPassword: getEnvString("OKX_PASSWORD", ""),
    okxPasswordPrompt: null,
    output: getEnvString("AXIS_PHRASE_CSV_OUTPUT", DEFAULTS.output),
    retryErrorsFrom: getEnvString("AXIS_RETRY_ERRORS_FROM", ""),
    skipEnvFile: false,
    sort: getEnvInteger("AXIS_SORT", DEFAULTS.sort),
    startIndex: getEnvPositiveInteger("AXIS_START_INDEX", DEFAULTS.startIndex),
    targetUrl: getEnvString("AXIS_TARGET_URL", DEFAULTS.targetUrl),
    timeoutMs: getEnvPositiveInteger("AXIS_TIMEOUT_MS", DEFAULTS.timeoutMs),
    walletOutput: getEnvString("AXIS_WALLET_CSV_OUTPUT", DEFAULTS.walletOutput),
  };

  if (options.retryErrorsFrom) {
    options.interactive = false;
  }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case "--limit":
        hasCliLimit = true;
        options.hasExplicitLimit = true;
        options.limit = positiveInteger(argv[++index], argument);
        break;
      case "--concurrency":
        options.concurrency = positiveInteger(argv[++index], argument);
        break;
      case "--cookie-output":
      case "--cookie-csv-output":
        options.cookieOutput = requiredValue(argv[++index], argument);
        break;
      case "--include-cookies":
        options.includeCookies = true;
        break;
      case "--start-index":
        hasCliRange = true;
        options.hasExplicitRange = true;
        options.startIndex = positiveInteger(argv[++index], argument);
        break;
      case "--end-index":
        hasCliRange = true;
        options.hasExplicitRange = true;
        options.endIndex = positiveInteger(argv[++index], argument);
        break;
      case "--sort":
        options.sort = Number.parseInt(requiredValue(argv[++index], argument), 10);
        break;
      case "--output":
      case "--csv-output":
        options.output = requiredValue(argv[++index], argument);
        break;
      case "--error-output":
        options.errorOutput = requiredValue(argv[++index], argument);
        break;
      case "--wallet-output":
      case "--wallet-address-output":
        options.walletOutput = requiredValue(argv[++index], argument);
        break;
      case "--target-url":
        options.targetUrl = requiredValue(argv[++index], argument);
        break;
      case "--timeout-ms":
        options.timeoutMs = positiveInteger(argv[++index], argument);
        break;
      case "--api-base":
        options.apiBase = requiredValue(argv[++index], argument).replace(/\/$/u, "");
        break;
      case "--okx-extension-id":
        options.okxExtensionId = normalizeOkxExtensionId(
          requiredValue(argv[++index], argument),
          argument,
        );
        break;
      case "--okx-password":
        options.okxPassword = requiredValue(argv[++index], argument);
        break;
      case "--env-file":
        options.envFile = requiredValue(argv[++index], argument);
        break;
      case "--skip-env-file":
        options.skipEnvFile = true;
        break;
      case "--retry-errors-from":
        options.retryErrorsFrom = requiredValue(argv[++index], argument);
        options.interactive = false;
        break;
      case "--keep-open":
        options.keepOpen = true;
        break;
      case "--interactive":
        options.interactive = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }

  if (hasCliLimit && hasCliRange) {
    throw new Error("Use either --limit or --start-index/--end-index, not both");
  }
  if (hasCliLimit) {
    options.hasExplicitRange = false;
  }
  if (hasCliRange) {
    options.hasExplicitLimit = false;
  }
  if (options.hasExplicitLimit && options.hasExplicitRange) {
    throw new Error("Use either AXIS_LIMIT or AXIS_START_INDEX/AXIS_END_INDEX, not both");
  }
  if (options.endIndex < options.startIndex) {
    throw new Error("--end-index must be >= --start-index");
  }
  if (!options.hasExplicitLimit) {
    options.limit = options.endIndex - options.startIndex + 1;
  }
  if (userArgv.length > 0 && !argv.includes("--interactive")) {
    options.interactive = false;
  }
  return options;
}

function printHelp() {
  const combinedMode = process.argv.includes("--include-cookies");
  process.stdout.write(`
Usage: node scripts/${combinedMode ? "get-axis-cookies-and-backup-phrases-batch.mjs" : "backup-axis-wallet-phrases-batch.mjs"} [options]

${combinedMode
    ? "Gets Axis cookies and backs up the phrase plus Deposit wallet address in one profile session."
    : "Backs up the phrase and Deposit wallet address for Axis profiles that are already logged in."}
Values are written to separate local CSV files.

Options:
  --limit <n>             Number of profiles. Default: ${DEFAULTS.limit}
  --concurrency <n>       Parallel profile workers. Default: ${DEFAULTS.concurrency}
  --include-cookies       Get cookies and back up the phrase in the same profile session
  --cookie-output <path>  Cookie CSV path for --include-cookies. Default: ${DEFAULTS.cookieOutput}
  --start-index <n>       Start profile index. Default: ${DEFAULTS.startIndex}
  --end-index <n>         End profile index. Default: ${DEFAULTS.endIndex}
  --sort <0|1|2|3>        GPM sort mode. Default: ${DEFAULTS.sort}
  --output <path>         Phrase CSV path. Default: ${DEFAULTS.output}
  --csv-output <path>     Alias of --output
  --wallet-output <path>  Wallet-address CSV path. Default: ${DEFAULTS.walletOutput}
  --error-output <path>   Error JSON path. Default: derived from --output
  --target-url <url>      Axis page. Default: ${DEFAULTS.targetUrl}
  --timeout-ms <n>        UI timeout per profile. Default: ${DEFAULTS.timeoutMs}
  --api-base <url>        GPM API URL. Default: ${DEFAULTS.apiBase}
  --okx-extension-id <id> OKX Wallet extension ID. Default: ${DEFAULT_OKX_EXTENSION_ID}
  --okx-password <text>   OKX password. Prefer OKX_PASSWORD env
  --env-file <path>       ENV config file. Default: axis-cookies.env
  --skip-env-file         Do not load an ENV file
  --retry-errors-from <p> Retry only profiles from a previous error JSON
  --keep-open             Keep profiles open after processing
  --interactive           Prompt for profile range and output
  --help                   Show help
`.trim() + "\n");
}

function getAppBaseDir() {
  const executableDirectory = dirname(process.execPath);
  const entryDirectory = process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd();
  return process.argv0 && process.argv0.toLowerCase().includes("node")
    ? process.cwd()
    : executableDirectory || entryDirectory;
}

function resolvePath(filePath) {
  return isAbsolute(filePath) ? filePath : join(getAppBaseDir(), filePath);
}

function formatTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    pad(date.getDate()),
    pad(date.getMonth() + 1),
    date.getFullYear(),
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join("-");
}

function deriveErrorOutput(csvOutput) {
  return csvOutput.toLowerCase().endsWith(".csv")
    ? `${csvOutput.slice(0, -4)}.errors.json`
    : `${csvOutput}.errors.json`;
}

function buildRunPaths(output, walletOutput, cookieOutput, errorOutput, timestamp, includeCookies = false) {
  const resolvedOutput = resolvePath(output);
  const outputInfo = parse(resolvedOutput);
  const runDirectory = join(
    outputInfo.dir,
    includeCookies ? `axis-cookies-and-phrases-${timestamp}` : `${outputInfo.name}-${timestamp}`,
  );
  const resolvedError = parse(errorOutput || deriveErrorOutput(output));
  return {
    csvOutputPath: join(runDirectory, outputInfo.base),
    cookieOutputPath: join(runDirectory, parse(cookieOutput).base),
    errorOutputPath: join(runDirectory, resolvedError.base),
    logFilePath: join(
      runDirectory,
      includeCookies ? "axis-cookies-and-phrases.log" : "axis-wallet-phrases.log",
    ),
    runDirectory,
    walletOutputPath: join(runDirectory, parse(walletOutput).base),
  };
}

function queueLog(line) {
  if (!LOG_STATE.filePath) {
    return;
  }
  const filePath = LOG_STATE.filePath;
  LOG_STATE.pendingWrite = LOG_STATE.pendingWrite
    .then(() => appendFile(filePath, line, "utf8"))
    .catch(() => {});
}

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stderr.write(line);
  queueLog(line);
}

function profileLog(profileLabel, message) {
  log(`[${profileLabel}] ${message}`);
}

async function flushLogs() {
  await LOG_STATE.pendingWrite;
}

async function withExclusiveLock(lockState, task) {
  let release;
  const previous = lockState.tail;
  lockState.tail = new Promise((resolveLock) => {
    release = resolveLock;
  });

  await previous;
  try {
    return await task();
  } finally {
    release();
  }
}

async function selectProfiles(options) {
  if (options.retryErrorsFrom) {
    const raw = await readFile(resolvePath(options.retryErrorsFrom), "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Invalid JSON in retry file");
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Retry file must contain an array");
    }
    return parsed.map((item, index) => ({
      id: item.profileId,
      index: item.index ?? index + 1,
      name: item.profileName,
    }));
  }

  const requestedCount = options.startIndex - 1 + options.limit;
  const profiles = await listProfiles({
    apiBase: options.apiBase,
    limit: requestedCount,
    sort: options.sort,
  });
  return profiles.slice(options.startIndex - 1, options.startIndex - 1 + options.limit);
}

async function promptOptions(options) {
  if (!options.interactive) {
    return options;
  }

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write("Backup Axis phrase cho cac profile da login.\n");
    const startAnswer = await readline.question(`Start index [${options.startIndex}]: `);
    const startIndex = startAnswer.trim()
      ? positiveInteger(startAnswer.trim(), "start index")
      : options.startIndex;
    const endAnswer = await readline.question(`End index [${options.endIndex}]: `);
    const endIndex = endAnswer.trim()
      ? positiveInteger(endAnswer.trim(), "end index")
      : options.endIndex;
    if (endIndex < startIndex) {
      throw new Error("End index must be >= start index");
    }
    const outputAnswer = await readline.question(`CSV output [${options.output}]: `);
    const concurrencyAnswer = await readline.question(`Concurrency [${options.concurrency}]: `);
    const concurrency = concurrencyAnswer.trim()
      ? positiveInteger(concurrencyAnswer.trim(), "concurrency")
      : options.concurrency;
    const okxExtensionAnswer = await readline.question(`OKX extension ID [${options.okxExtensionId}]: `);
    const okxExtensionId = okxExtensionAnswer.trim()
      ? normalizeOkxExtensionId(okxExtensionAnswer.trim(), "OKX extension ID")
      : options.okxExtensionId;
    return {
      ...options,
      concurrency,
      endIndex,
      hasExplicitLimit: false,
      hasExplicitRange: true,
      limit: endIndex - startIndex + 1,
      okxExtensionId,
      output: outputAnswer.trim() || options.output,
      startIndex,
    };
  } finally {
    readline.close();
  }
}

async function findPhraseFrame(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const copyPhraseButton = frame.locator("button").filter({ hasText: /^\s*Copy Phrase\s*$/i }).first();
      if (await copyPhraseButton.isVisible().catch(() => false)) {
        return { copyPhraseButton, frame };
      }
    }
    await delay(500);
  }
  throw new CopyPhraseButtonTimeoutError();
}

async function openPhraseExportModal(page, profileLabel, timeoutMs) {
  const exportButton = await waitForAnyLocator([
    page.locator("button").filter({ hasText: /^\s*Export private key\s*$/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /^\s*Export private key\s*$/i }).first(),
    page.locator("text=/^\\s*Export private key\\s*$/i").first(),
  ], timeoutMs, "Axis Export private key button");

  profileLog(profileLabel, "opening the phrase export modal");
  await exportButton.click();
  await shortPause(1_000);
}

async function extractVisibleAxisDepositAddress(page) {
  return page.evaluate(() => {
    const fullAddressPattern = /0x[a-fA-F0-9]{40}/g;
    const isVisible = (element) => {
      const style = window.getComputedStyle(element);
      const rectangle = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number.parseFloat(style.opacity || "1") > 0
        && rectangle.width > 0
        && rectangle.height > 0;
    };
    const visibleElements = [...document.querySelectorAll("body *")].filter(isVisible);
    const textOf = (element) => element.innerText?.trim() ?? "";
    const findAddress = (text) => text.match(fullAddressPattern)?.[0] ?? "";

    const labelElement = visibleElements.find((element) => /^Deposit wallet address$/i.test(textOf(element)));
    if (labelElement) {
      let currentElement = labelElement.parentElement;
      for (let depth = 0; currentElement && depth < 6; depth += 1) {
        const address = findAddress(textOf(currentElement));
        if (address) {
          return address;
        }
        currentElement = currentElement.parentElement;
      }
    }

    const depositModal = visibleElements.find((element) => /Deposit & Withdraw/i.test(textOf(element)));
    if (depositModal) {
      const address = findAddress(textOf(depositModal));
      if (address) {
        return address;
      }
    }

    return findAddress(visibleElements.map(textOf).join("\n"));
  }).catch(() => "");
}

async function waitForAxisDepositWalletAddress(page, profileLabel, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const address = await extractVisibleAxisDepositAddress(page);
    if (/^0x[a-fA-F0-9]{40}$/u.test(address)) {
      profileLog(profileLabel, "Deposit wallet address captured and validated");
      return address;
    }
    await delay(500);
  }
  throw new Error("Timed out waiting for the full Deposit wallet address");
}

function isAxisPageUrl(value) {
  try {
    return new URL(value).hostname === "hub.axisrobotics.ai";
  } catch {
    return false;
  }
}

async function openAxisHome(page, targetUrl, profileLabel) {
  if (isAxisPageUrl(page.url())) {
    profileLog(profileLabel, `using the existing Axis tab: ${page.url()}`);
    await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
    return;
  }

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      profileLog(profileLabel, `opening ${targetUrl} (attempt ${attempt}/3)`);
      await page.goto(targetUrl, { timeout: 60_000, waitUntil: "domcontentloaded" });
      return;
    } catch (error) {
      lastError = error;
      if (isAxisPageUrl(page.url())) {
        profileLog(profileLabel, "navigation was interrupted after the Axis page opened; continuing with the current tab");
        await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
        return;
      }
      profileLog(
        profileLabel,
        `Axis navigation attempt ${attempt}/3 failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
      );
      await delay(1_500);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function writeClipboard(frame, value) {
  return frame.evaluate(async (clipboardValue) => {
    try {
      await navigator.clipboard.writeText(clipboardValue);
      return true;
    } catch {
      return false;
    }
  }, value).catch(() => false);
}

async function readClipboard(frame) {
  return frame.evaluate(async () => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return "";
    }
  }).catch(() => "");
}

function normalizeAndValidatePhrase(value, sentinel) {
  const phrase = String(value ?? "").trim().replace(/\s+/gu, " ");
  if (!phrase || phrase === sentinel) {
    throw new Error("Copy Phrase did not place a new value on the clipboard");
  }
  const words = phrase.split(" ");
  if (!VALID_PHRASE_WORD_COUNTS.has(words.length)) {
    throw new Error(`Copied value is not a valid recovery phrase length (${words.length} words)`);
  }
  return phrase;
}

async function copyPhrase(page, context, profileLabel, timeoutMs) {
  const { copyPhraseButton, frame } = await findPhraseFrame(page, timeoutMs);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});

  profileLog(profileLabel, "waiting for the shared clipboard lock");
  return withExclusiveLock(CLIPBOARD_LOCK, async () => {
    profileLog(profileLabel, "acquired the shared clipboard lock");
    const sentinel = `axis-phrase-backup-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await writeClipboard(frame, sentinel);
    if (frame !== page.mainFrame()) {
      await writeClipboard(page.mainFrame(), sentinel);
    }

    try {
      profileLog(profileLabel, "clicking Copy Phrase");
      await copyPhraseButton.click();
      await shortPause(1_000);

      const frameValue = await readClipboard(frame);
      const clipboardValue = frameValue && frameValue !== sentinel
        ? frameValue
        : await readClipboard(page.mainFrame());
      const phrase = normalizeAndValidatePhrase(clipboardValue, sentinel);
      profileLog(profileLabel, `phrase copied and validated (${phrase.split(" ").length} words)`);
      return phrase;
    } finally {
      await writeClipboard(frame, "");
      if (frame !== page.mainFrame()) {
        await writeClipboard(page.mainFrame(), "");
      }
      profileLog(profileLabel, "cleared the clipboard and released the shared lock");
    }
  });
}

async function prepareOkxWalletBeforeAxis(context, axisPage, options, profileLabel) {
  profileLog(profileLabel, "preparing OKX wallet before opening Axis backup flow");
  await withExclusiveLock(OKX_WALLET_LOCK, async () => {
    profileLog(profileLabel, "acquired the shared OKX wallet lock");
    const walletPage = await ensureOkxUnlocked(context, options, profileLabel);
    if (walletPage && !walletPage.isClosed()) {
      profileLog(profileLabel, "OKX wallet is ready; closing its home tab before returning to Axis");
      await walletPage.close().catch(() => {});
    }
  });

  await axisPage.bringToFront().catch(() => {});
  await shortPause(1_000);
}

async function waitForAxisWalletAtCheckpoints(page, profileLabel, reloadAttempt, reloadAttempts) {
  const totalChecks = PHRASE_RETRY_WALLET_CHECK_DELAYS_MS.length;
  for (let checkIndex = 0; checkIndex < totalChecks; checkIndex += 1) {
    const delayMs = PHRASE_RETRY_WALLET_CHECK_DELAYS_MS[checkIndex];
    profileLog(
      profileLabel,
      `waiting ${delayMs / 1_000}s before wallet icon check ${checkIndex + 1}/${totalChecks} after reload ${reloadAttempt}/${reloadAttempts}`,
    );
    await delay(delayMs);

    if (await hasAxisConnectedWallet(page, profileLabel)) {
      profileLog(
        profileLabel,
        `Axis wallet icon recovered on check ${checkIndex + 1}/${totalChecks} after reload ${reloadAttempt}/${reloadAttempts}`,
      );
      return true;
    }
    profileLog(
      profileLabel,
      `Axis wallet icon is still missing after check ${checkIndex + 1}/${totalChecks}`,
    );
  }

  return false;
}

async function reloadAxisUntilWalletReturns(page, profileLabel) {
  const totalAttempts = PHRASE_RETRY_WALLET_RELOAD_ATTEMPTS;
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    if (attempt > 1) {
      profileLog(
        profileLabel,
        `wallet icon still missing; waiting ${PHRASE_RETRY_WALLET_RELOAD_PAUSE_MS / 1_000}s before reload ${attempt}/${totalAttempts}`,
      );
      await delay(PHRASE_RETRY_WALLET_RELOAD_PAUSE_MS);
    }

    profileLog(
      profileLabel,
      `reloading Axis for wallet recovery (${attempt}/${totalAttempts})`,
    );
    await page.bringToFront().catch(() => {});
    await page.reload({
      timeout: 60_000,
      waitUntil: "domcontentloaded",
    });
    await shortPause(2_000);

    const loggedIn = await waitForAxisWalletAtCheckpoints(
      page,
      profileLabel,
      attempt,
      totalAttempts,
    );
    if (loggedIn) {
      return;
    }
  }

  throw new Error(
    `Axis wallet icon did not return after ${totalAttempts} reload attempts with 10s, 15s, and 20s checks`,
  );
}

async function copyPhraseWithReloadRetry(page, context, profileLabel, timeoutMs) {
  for (let attempt = 1; attempt <= COPY_PHRASE_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      await reloadAxisUntilWalletReturns(page, profileLabel);
      await openAxisDepositModal(page, profileLabel);
      await waitForAxisDepositWalletAddress(page, profileLabel, timeoutMs);
    }

    await openPhraseExportModal(page, profileLabel, timeoutMs);
    try {
      return await copyPhrase(page, context, profileLabel, COPY_PHRASE_WAIT_TIMEOUT_MS);
    } catch (error) {
      if (!(error instanceof CopyPhraseButtonTimeoutError) || attempt >= COPY_PHRASE_MAX_ATTEMPTS) {
        throw error;
      }

      profileLog(
        profileLabel,
        `Copy Phrase did not appear within ${COPY_PHRASE_WAIT_TIMEOUT_MS / 1_000}s; reloading and retrying Deposit once`,
      );
    }
  }

  throw new Error("Copy Phrase retry ended unexpectedly");
}

function escapeCsv(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

async function persistPhraseCsv(filePath, results) {
  const resolvedPath = resolvePath(filePath);
  await mkdir(dirname(resolvedPath), { recursive: true });
  const successfulResults = results.filter((result) => result.phrase);
  const rows = [
    ["Profile name", "Phrase"].map(escapeCsv).join(","),
    ...successfulResults.map((result) => [result.profileName, result.phrase].map(escapeCsv).join(",")),
  ];
  await writeFile(resolvedPath, `\ufeff${rows.join("\n")}\n`, "utf8");
}

async function persistCookieCsv(filePath, results) {
  const resolvedPath = resolvePath(filePath);
  await mkdir(dirname(resolvedPath), { recursive: true });
  const cookieResults = results.filter((result) => result.cookieHeader);
  const rows = [
    ["Profile name", "Cookie"].map(escapeCsv).join(","),
    ...cookieResults.map((result) => [result.profileName, result.cookieHeader].map(escapeCsv).join(",")),
  ];
  await writeFile(resolvedPath, `\ufeff${rows.join("\n")}\n`, "utf8");
}

async function persistWalletAddressCsv(filePath, results) {
  const resolvedPath = resolvePath(filePath);
  await mkdir(dirname(resolvedPath), { recursive: true });
  const addressResults = results.filter((result) => result.walletAddress);
  const rows = [
    ["Profile name", "Wallet address"].map(escapeCsv).join(","),
    ...addressResults.map((result) => [result.profileName, result.walletAddress].map(escapeCsv).join(",")),
  ];
  await writeFile(resolvedPath, `\ufeff${rows.join("\n")}\n`, "utf8");
}

async function persistErrors(filePath, results) {
  const resolvedPath = resolvePath(filePath);
  await mkdir(dirname(resolvedPath), { recursive: true });
  const errors = results
    .filter((result) => result.status !== "success")
    .map((result) => ({
      error: result.error,
      index: result.index,
      profileId: result.profileId,
      profileName: result.profileName,
      retriedAt: new Date().toISOString(),
      status: result.status,
    }));
  await writeFile(resolvedPath, `${JSON.stringify(errors, null, 2)}\n`, "utf8");
}

async function processProfile(profile, options) {
  const result = {
    index: profile.index,
    profileId: profile.id,
    profileName: profile.name,
  };
  let browser;

  try {
    log(`[profile ${profile.index}] starting ${profile.name} (${profile.id})`);
    const startData = await startProfile(options.apiBase, profile.id);
    const endpoint = normalizeRemoteDebuggingAddress(startData.remote_debugging_address);
    browser = await connectToBrowser(endpoint);
    const { context, page } = await getOrCreatePage(browser, options.targetUrl);
    const profileLabel = `profile ${profile.index}`;

    if (options.includeCookies) {
      await openAxisHome(page, options.targetUrl, profileLabel);
      await shortPause(2_000);
      profileLog(profileLabel, "getting cookies before phrase backup in the same browser session");
      const cookieResult = await getCookieResultWithWalletFlow(
        context,
        page,
        options,
        profileLabel,
      );
      result.cookieHeader = cookieResult.cookieHeader;
      profileLog(
        profileLabel,
        `cookie set captured (${cookieResult.cookies.map((cookie) => cookie.name).join(", ")})`,
      );
      await page.bringToFront().catch(() => {});
      await shortPause(1_000);
    } else {
      await prepareOkxWalletBeforeAxis(context, page, options, profileLabel);
      await openAxisHome(page, options.targetUrl, profileLabel);
      await shortPause(2_000);
    }

    const loggedIn = await waitForAxisConnectedWalletWithReloads(page, profileLabel, 10_000, 1);
    if (!loggedIn) {
      throw new Error("Profile is not logged in to Axis; account/wallet icon was not found");
    }

    await openAxisDepositModal(page, profileLabel);
    result.walletAddress = await waitForAxisDepositWalletAddress(page, profileLabel, options.timeoutMs);
    result.phrase = await copyPhraseWithReloadRetry(page, context, profileLabel, options.timeoutMs);
    result.status = "success";
  } catch (error) {
    result.status = "error";
    result.error = error instanceof Error ? error.message : String(error);
    log(`[profile ${profile.index}] error: ${result.error}`);
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        log(`[profile ${profile.index}] browser close warning: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!options.keepOpen) {
      try {
        await closeProfile(options.apiBase, profile.id);
      } catch (error) {
        log(`[profile ${profile.index}] profile close warning: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return result;
}

async function runProfiles(profiles, options, onResult) {
  const results = new Array(profiles.length);
  const workerCount = Math.min(options.concurrency, profiles.length);
  let cursor = 0;

  async function worker(workerIndex) {
    if (workerIndex > 0) {
      const startDelayMs = workerIndex * 1_500;
      log(`[worker ${workerIndex + 1}/${workerCount}] staggered start delay ${startDelayMs}ms`);
      await delay(startDelayMs);
    }

    while (true) {
      const currentIndex = cursor;
      cursor += 1;
      if (currentIndex >= profiles.length) {
        return;
      }

      results[currentIndex] = await processProfile(profiles[currentIndex], options);
      const partialResults = results.filter(Boolean);
      await withExclusiveLock(PERSIST_LOCK, () => onResult(partialResults));
    }
  }

  await Promise.all(Array.from({ length: workerCount }, (_, workerIndex) => worker(workerIndex)));
  return results;
}

async function main() {
  const argv = process.argv.slice(2);
  let envConfig = { keys: [], loaded: false, path: "" };

  if (!argv.includes("--help") && !argv.includes("-h") && !argv.includes("--skip-env-file")) {
    envConfig = await loadEnvConfig({ argv, defaultFileName: "axis-cookies.env" });
  }

  const parsedOptions = parseArgs(argv);
  await assertGpmApiReady(parsedOptions.apiBase, parsedOptions.sort);
  const options = await promptOptions(parsedOptions);
  const paths = buildRunPaths(
    options.output,
    options.walletOutput,
    options.cookieOutput,
    options.errorOutput,
    formatTimestamp(),
    options.includeCookies,
  );

  await mkdir(paths.runDirectory, { recursive: true });
  LOG_STATE.filePath = paths.logFilePath;
  configureLogger((message) => log(message));

  log(options.includeCookies
    ? `[init] combined cookie and phrase backup in one profile session`
    : `[init] phrase and Deposit wallet-address backup; profiles must already be logged in`);
  log(options.includeCookies
    ? `[init] concurrency ${options.concurrency}; OKX opens only when cookies/login are missing, then phrase backup reuses the same session`
    : `[init] concurrency ${options.concurrency}; OKX preparation and Copy Phrase clipboard access use shared locks`);
  log(`[init] OKX extension ID: ${options.okxExtensionId}`);
  log(`[init] phrase CSV: ${paths.csvOutputPath}`);
  if (options.includeCookies) {
    log(`[init] cookie CSV: ${paths.cookieOutputPath}`);
  }
  log(`[init] wallet address CSV: ${paths.walletOutputPath}`);
  log(`[init] errors: ${paths.errorOutputPath}`);
  log(envConfig.loaded
    ? `[init] loaded ENV config: ${envConfig.path} (${envConfig.keys.length} keys)`
    : `[init] ENV config not found, using CLI/defaults: ${envConfig.path || "axis-cookies.env"}`);

  const profiles = await selectProfiles(options);
  if (profiles.length === 0) {
    throw new Error("No profiles returned by GPM");
  }
  log(`[init] selected ${profiles.length} profile(s)`);

  const results = await runProfiles(profiles, options, async (partialResults) => {
    await persistPhraseCsv(paths.csvOutputPath, partialResults);
    if (options.includeCookies) {
      await persistCookieCsv(paths.cookieOutputPath, partialResults);
    }
    await persistWalletAddressCsv(paths.walletOutputPath, partialResults);
    await persistErrors(paths.errorOutputPath, partialResults);
  });

  const successCount = results.filter((result) => result.status === "success").length;
  const errorCount = results.length - successCount;
  log(`[done] ${successCount} success, ${errorCount} error out of ${results.length} profile(s)`);
  log(`[done] phrase CSV saved locally; phrase values were not written to logs`);
  if (options.includeCookies) {
    log(`[done] ${results.filter((result) => result.cookieHeader).length} cookie row(s) saved locally`);
  }
  log(`[done] wallet address CSV saved locally`);
  await flushLogs();

  if (errorCount > 0) {
    process.exitCode = 2;
  }
}

main().catch(async (error) => {
  log(`Fatal: ${error instanceof Error ? error.message : String(error)}`);
  await flushLogs().catch(() => {});
  process.exitCode = 1;
});
