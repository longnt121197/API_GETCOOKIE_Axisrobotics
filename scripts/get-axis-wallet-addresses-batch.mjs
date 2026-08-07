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
  getOrCreatePage,
  listProfiles,
  normalizeRemoteDebuggingAddress,
  normalizeOkxExtensionId,
  openAxisDepositModal,
  shortPause,
  startProfile,
  waitForAxisConnectedWalletWithReloads,
} from "./axis-login.mjs";
import { loadEnvConfig } from "./env-config.mjs";

const DEFAULTS = {
  apiBase: "http://127.0.0.1:19995",
  concurrency: 3,
  endIndex: 200,
  errorOutput: "",
  limit: 200,
  output: "axis-wallet-addresses.csv",
  sort: 2,
  startIndex: 1,
  targetUrl: "https://hub.axisrobotics.ai/",
  timeoutMs: 45_000,
};

const LOG_STATE = {
  filePath: "",
  pendingWrite: Promise.resolve(),
};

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
  const hasEnvLimit = hasEnvValue("AXIS_LIMIT");
  const hasEnvRange = hasEnvValue("AXIS_START_INDEX") || hasEnvValue("AXIS_END_INDEX");
  let hasCliLimit = false;
  let hasCliRange = false;

  const options = {
    apiBase: getEnvString("AXIS_API_BASE", DEFAULTS.apiBase).replace(/\/$/u, ""),
    concurrency: getEnvPositiveInteger("AXIS_CONCURRENCY", DEFAULTS.concurrency),
    endIndex: getEnvPositiveInteger("AXIS_END_INDEX", DEFAULTS.endIndex),
    envFile: "",
    errorOutput: getEnvString("AXIS_ERROR_OUTPUT", DEFAULTS.errorOutput),
    hasExplicitLimit: hasEnvLimit,
    hasExplicitRange: hasEnvRange,
    interactive: getEnvBoolean("AXIS_INTERACTIVE", argv.length === 0),
    keepOpen: getEnvBoolean("AXIS_KEEP_OPEN", false),
    limit: getEnvPositiveInteger("AXIS_LIMIT", DEFAULTS.limit),
    okxExtensionId: normalizeOkxExtensionId(
      getEnvString("OKX_EXTENSION_ID", DEFAULT_OKX_EXTENSION_ID),
    ),
    okxPassword: getEnvString("OKX_PASSWORD", ""),
    okxPasswordPrompt: null,
    output: getEnvString("AXIS_WALLET_CSV_OUTPUT", DEFAULTS.output),
    retryErrorsFrom: getEnvString("AXIS_RETRY_ERRORS_FROM", ""),
    skipEnvFile: false,
    sort: getEnvInteger("AXIS_SORT", DEFAULTS.sort),
    startIndex: getEnvPositiveInteger("AXIS_START_INDEX", DEFAULTS.startIndex),
    targetUrl: getEnvString("AXIS_TARGET_URL", DEFAULTS.targetUrl),
    timeoutMs: getEnvPositiveInteger("AXIS_TIMEOUT_MS", DEFAULTS.timeoutMs),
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
      case "--wallet-output":
      case "--wallet-address-output":
        options.output = requiredValue(argv[++index], argument);
        break;
      case "--error-output":
        options.errorOutput = requiredValue(argv[++index], argument);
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
  if (argv.length > 0 && !argv.includes("--interactive")) {
    options.interactive = false;
  }
  return options;
}

function printHelp() {
  process.stdout.write(`
Usage: node scripts/get-axis-wallet-addresses-batch.mjs [options]

Gets only the public Deposit wallet address for logged-in Axis profiles.
It does not open the private-key export screen or access the clipboard.

Options:
  --limit <n>             Number of profiles. Default: ${DEFAULTS.limit}
  --concurrency <n>       Parallel profile workers. Default: ${DEFAULTS.concurrency}
  --start-index <n>       Start profile index. Default: ${DEFAULTS.startIndex}
  --end-index <n>         End profile index. Default: ${DEFAULTS.endIndex}
  --sort <0|1|2|3>        GPM sort mode. Default: ${DEFAULTS.sort}
  --output <path>         Wallet-address CSV path. Default: ${DEFAULTS.output}
  --csv-output <path>     Alias of --output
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

function buildRunPaths(output, errorOutput, timestamp) {
  const resolvedOutput = resolvePath(output);
  const outputInfo = parse(resolvedOutput);
  const runDirectory = join(outputInfo.dir, `${outputInfo.name}-${timestamp}`);
  const resolvedError = parse(errorOutput || deriveErrorOutput(output));
  return {
    csvOutputPath: join(runDirectory, outputInfo.base),
    errorOutputPath: join(runDirectory, resolvedError.base),
    logFilePath: join(runDirectory, "axis-wallet-addresses.log"),
    runDirectory,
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
    process.stdout.write("Lay rieng dia chi vi Deposit cua Axis.\n");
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

    const labelElement = visibleElements.find((element) => (
      /^Deposit wallet address$/i.test(textOf(element))
    ));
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

async function prepareOkxWalletBeforeAxis(context, axisPage, options, profileLabel) {
  profileLog(profileLabel, "preparing OKX wallet before opening Axis wallet-address flow");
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

function escapeCsv(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

async function persistWalletAddressCsv(filePath, results) {
  const resolvedPath = resolvePath(filePath);
  await mkdir(dirname(resolvedPath), { recursive: true });
  const addressResults = results.filter((result) => result.walletAddress);
  const rows = [
    ["Profile name", "Wallet address"].map(escapeCsv).join(","),
    ...addressResults.map((result) => (
      [result.profileName, result.walletAddress].map(escapeCsv).join(",")
    )),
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

    await prepareOkxWalletBeforeAxis(context, page, options, profileLabel);
    await openAxisHome(page, options.targetUrl, profileLabel);
    await shortPause(2_000);

    const loggedIn = await waitForAxisConnectedWalletWithReloads(page, profileLabel, 10_000, 1);
    if (!loggedIn) {
      throw new Error("Profile is not logged in to Axis; account/wallet icon was not found");
    }

    await openAxisDepositModal(page, profileLabel);
    result.walletAddress = await waitForAxisDepositWalletAddress(
      page,
      profileLabel,
      options.timeoutMs,
    );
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
    options.errorOutput,
    formatTimestamp(),
  );

  await mkdir(paths.runDirectory, { recursive: true });
  LOG_STATE.filePath = paths.logFilePath;
  configureLogger((message) => log(message));

  log("[init] dedicated Deposit wallet-address export; profiles must already be logged in");
  log(`[init] concurrency ${options.concurrency}; OKX preparation uses a shared lock`);
  log("[init] private-key export and clipboard access are disabled in this script");
  log(`[init] OKX extension ID: ${options.okxExtensionId}`);
  log(`[init] wallet address CSV: ${paths.csvOutputPath}`);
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
    await persistWalletAddressCsv(paths.csvOutputPath, partialResults);
    await persistErrors(paths.errorOutputPath, partialResults);
  });

  const successCount = results.filter((result) => result.status === "success").length;
  const errorCount = results.length - successCount;
  log(`[done] ${successCount} success, ${errorCount} error out of ${results.length} profile(s)`);
  log("[done] wallet address CSV saved locally");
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
