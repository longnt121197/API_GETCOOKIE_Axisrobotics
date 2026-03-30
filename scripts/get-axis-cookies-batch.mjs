import { chromium } from "playwright-core";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import readline from "node:readline";

const REQUIRED_COOKIE_NAMES = [
  "privy-session",
  "axis_session",
  "privy-token",
];

const OKX_EXTENSION_ORIGIN = "chrome-extension://oaonnfepgafchfeggefgljggcbeejddn";
const OKX_EXTENSION_HOME_URL = `${OKX_EXTENSION_ORIGIN}/home.html#/unlock`;

const DEFAULTS = {
  apiBase: "http://127.0.0.1:19995",
  concurrency: 1,
  endIndex: 200,
  errorOutput: "",
  limit: 200,
  output: "axis-cookies.json",
  perPage: 100,
  sort: 2,
  startIndex: 1,
  targetUrl: "https://hub.axisrobotics.ai/?tab=hub",
  timeoutMs: 180_000,
  pollIntervalMs: 1_500,
};

function parseArgs(argv) {
  const options = {
    apiBase: DEFAULTS.apiBase,
    concurrency: DEFAULTS.concurrency,
    endIndex: DEFAULTS.endIndex,
    errorOutput: DEFAULTS.errorOutput,
    hasExplicitRange: false,
    hasExplicitLimit: false,
    interactive: argv.length === 0,
    keepOpen: false,
    limit: DEFAULTS.limit,
    okxPassword: process.env.OKX_PASSWORD ?? "",
    okxPasswordPrompt: null,
    output: DEFAULTS.output,
    retryErrorsFrom: "",
    sort: DEFAULTS.sort,
    startIndex: DEFAULTS.startIndex,
    targetUrl: DEFAULTS.targetUrl,
    txtOutput: "",
    timeoutMs: DEFAULTS.timeoutMs,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    switch (arg) {
      case "--limit":
        options.hasExplicitLimit = true;
        options.limit = parsePositiveInteger(argv[++index], "--limit");
        break;
      case "--concurrency":
        options.concurrency = parsePositiveInteger(argv[++index], "--concurrency");
        break;
      case "--error-output":
        options.errorOutput = requireValue(argv[++index], "--error-output");
        break;
      case "--start-index":
        options.hasExplicitRange = true;
        options.startIndex = parsePositiveInteger(argv[++index], "--start-index");
        break;
      case "--end-index":
        options.hasExplicitRange = true;
        options.endIndex = parsePositiveInteger(argv[++index], "--end-index");
        break;
      case "--sort":
        options.sort = parseInteger(argv[++index], "--sort");
        break;
      case "--output":
        options.output = requireValue(argv[++index], "--output");
        break;
      case "--timeout-ms":
        options.timeoutMs = parsePositiveInteger(argv[++index], "--timeout-ms");
        break;
      case "--txt-output":
        options.txtOutput = requireValue(argv[++index], "--txt-output");
        break;
      case "--target-url":
        options.targetUrl = requireValue(argv[++index], "--target-url");
        break;
      case "--api-base":
        options.apiBase = requireValue(argv[++index], "--api-base").replace(/\/$/, "");
        break;
      case "--retry-errors-from":
        options.retryErrorsFrom = requireValue(argv[++index], "--retry-errors-from");
        options.interactive = false;
        break;
      case "--keep-open":
        options.keepOpen = true;
        break;
      case "--okx-password":
        options.okxPassword = requireValue(argv[++index], "--okx-password");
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
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.hasExplicitLimit && options.hasExplicitRange) {
    throw new Error("Use either --limit or --start-index/--end-index, not both");
  }

  if (options.endIndex < options.startIndex) {
    throw new Error("--end-index must be greater than or equal to --start-index");
  }

  if (!options.hasExplicitLimit) {
    options.limit = options.endIndex - options.startIndex + 1;
  }

  return options;
}

function printHelp() {
  const helpText = `
Usage:
  node scripts/get-axis-cookies-batch.mjs [options]

Options:
  --limit <number>       Number of profiles to process. Default: ${DEFAULTS.limit}
  --concurrency <n>      Number of profiles to process in parallel. Default: ${DEFAULTS.concurrency}
  --error-output <path>  Output JSON path for failed profiles. Default: derived from --output
  --start-index <n>      1-based start index in the sorted profile list. Default: ${DEFAULTS.startIndex}
  --end-index <n>        1-based end index in the sorted profile list. Default: ${DEFAULTS.endIndex}
  --sort <0|1|2|3>       GPM sort mode. Default: ${DEFAULTS.sort}
  --output <path>        Output JSON path. Default: ${DEFAULTS.output}
  --txt-output <path>    Output TXT path. Default: derived from --output
  --timeout-ms <number>  Cookie wait timeout per profile. Default: ${DEFAULTS.timeoutMs}
  --target-url <url>     Page used to read cookies. Default: ${DEFAULTS.targetUrl}
  --api-base <url>       GPM API base URL. Default: ${DEFAULTS.apiBase}
  --retry-errors-from <path>
                        Re-run failed profiles from a previous error JSON file
  --okx-password <text>  OKX wallet password. Prefer OKX_PASSWORD env instead
  --keep-open            Do not close the profile after processing
  --interactive          Prompt for the run settings
  --help, -h             Show this help
`.trim();

  process.stdout.write(`${helpText}\n`);
}

function requireValue(value, flagName) {
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flagName}`);
  }

  return value;
}

function getAppBaseDir() {
  const execDir = dirname(process.execPath);
  const entryDir = process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd();

  // When packaged as an exe, process.execPath points to the app binary.
  // When running with node, prefer the current working directory.
  return process.argv0 && process.argv0.toLowerCase().includes("node")
    ? process.cwd()
    : execDir || entryDir;
}

function resolveOutputPath(filePath) {
  if (isAbsolute(filePath)) {
    return filePath;
  }

  return join(getAppBaseDir(), filePath);
}

function parseInteger(value, flagName) {
  const parsed = Number.parseInt(requireValue(value, flagName), 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid integer for ${flagName}: ${value}`);
  }

  return parsed;
}

function parsePositiveInteger(value, flagName) {
  const parsed = parseInteger(value, flagName);
  if (parsed <= 0) {
    throw new Error(`${flagName} must be a positive integer`);
  }

  return parsed;
}

function log(message) {
  process.stderr.write(`${new Date().toISOString()} ${message}\n`);
}

function walletLog(profileLabel, message) {
  log(`[${profileLabel}] [wallet] ${message}`);
}

async function delay(ms) {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function shortPause(ms = 1_500) {
  await delay(ms);
}

function randomIntBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function fetchJson(url, timeoutMs = 30_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal,
    });

    const text = await response.text();
    let json;

    try {
      json = text ? JSON.parse(text) : {};
    } catch (error) {
      throw new Error(`Invalid JSON from ${url}: ${text.slice(0, 500)}`);
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}: ${JSON.stringify(json)}`);
    }

    return json;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeRemoteDebuggingAddress(address) {
  if (!address) {
    throw new Error("GPM response did not include remote_debugging_address");
  }

  if (/^https?:\/\//i.test(address) || /^wss?:\/\//i.test(address)) {
    return address;
  }

  return `http://${address}`;
}

async function listProfiles({ apiBase, limit, sort }) {
  const collected = [];
  let page = 1;

  while (collected.length < limit) {
    const url = new URL("/api/v3/profiles", apiBase);
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", String(DEFAULTS.perPage));
    url.searchParams.set("sort", String(sort));

    log(`[profiles] requesting page ${page}`);
    const payload = await fetchJson(url.toString());

    if (!payload?.success || !Array.isArray(payload?.data)) {
      throw new Error(`Unexpected list profiles response: ${JSON.stringify(payload)}`);
    }

    collected.push(...payload.data);

    const totalPages = Number(payload?.pagination?.total_page ?? page);
    const received = payload.data.length;

    if (received === 0 || page >= totalPages) {
      break;
    }

    page += 1;
  }

  return collected.slice(0, limit).map((profile, index) => ({
    index: index + 1,
    id: profile.id,
    name: profile.name,
  }));
}

async function selectProfiles(options) {
  if (options.retryErrorsFrom) {
    return loadRetryProfiles(options.retryErrorsFrom);
  }

  const requiredCount = options.startIndex - 1 + options.limit;
  const profiles = await listProfiles({
    apiBase: options.apiBase,
    limit: requiredCount,
    sort: options.sort,
  });

  return profiles.slice(options.startIndex - 1, options.startIndex - 1 + options.limit);
}

async function loadRetryProfiles(retryErrorsFromPath) {
  const rawContent = await readFile(resolveOutputPath(retryErrorsFromPath), "utf8");
  let parsed;

  try {
    parsed = JSON.parse(rawContent);
  } catch (error) {
    throw new Error(`Invalid JSON in retry file ${retryErrorsFromPath}`);
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`Retry file ${retryErrorsFromPath} must contain an array`);
  }

  return parsed.map((item, index) => {
    if (!item?.profileId || !item?.profileName) {
      throw new Error(`Retry file ${retryErrorsFromPath} is missing profileId/profileName at item ${index + 1}`);
    }

    return {
      index: item.index ?? index + 1,
      id: item.profileId,
      name: item.profileName,
    };
  });
}

async function startProfile(apiBase, profileId) {
  const attemptStart = async () => {
    const url = new URL(`/api/v3/profiles/start/${profileId}`, apiBase);
    return fetchJson(url.toString(), 60_000);
  };

  let payload = await attemptStart();

  if (payload?.success && payload?.data && payload.data.success !== false) {
    return payload.data;
  }

  if (payload?.message === "ALREADY_OPEN") {
    log(`[start] profile ${profileId} already open, closing and retrying`);
    await closeProfile(apiBase, profileId);
    await delay(1_500);
    payload = await attemptStart();

    if (payload?.success && payload?.data && payload.data.success !== false) {
      return payload.data;
    }
  }

  if (payload?.data?.success === false) {
    throw new Error(`GPM reported profile start failure for ${profileId}: ${JSON.stringify(payload.data)}`);
  }

  throw new Error(`Failed to start profile ${profileId}: ${JSON.stringify(payload)}`);
}

async function closeProfile(apiBase, profileId) {
  const url = new URL(`/api/v3/profiles/close/${profileId}`, apiBase);
  return fetchJson(url.toString(), 30_000);
}

async function getOrCreatePage(browser, targetUrl) {
  let context = browser.contexts()[0];

  if (!context) {
    throw new Error("No browser context available after CDP connection");
  }

  let page = context.pages().find((currentPage) => currentPage.url().startsWith(targetUrl));

  if (!page) {
    const nonBlankPage = context.pages().find((currentPage) => currentPage.url() !== "about:blank");
    page = nonBlankPage ?? (await context.newPage());
  }

  return { context, page };
}

async function connectToBrowser(endpoint, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;

  while (Date.now() < deadline) {
    try {
      return await chromium.connectOverCDP(endpoint);
    } catch (error) {
      lastError = error;
      await delay(1_000);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function buildCookieHeader(cookiesByName) {
  return REQUIRED_COOKIE_NAMES.map((name) => {
    const cookie = cookiesByName.get(name);
    if (!cookie) {
      throw new Error(`Cannot build cookie header because ${name} is missing`);
    }

    return `${cookie.name}=${cookie.value}`;
  }).join("; ");
}

function summarizeFoundCookies(cookies) {
  const names = cookies.map((cookie) => cookie.name);
  return names.length > 0 ? names.join(", ") : "none";
}

function collectRequiredCookies(cookies) {
  const cookiesByName = new Map(
    cookies
      .filter((cookie) => REQUIRED_COOKIE_NAMES.includes(cookie.name))
      .map((cookie) => [cookie.name, cookie]),
  );

  const missing = REQUIRED_COOKIE_NAMES.filter((name) => !cookiesByName.has(name));
  if (missing.length > 0) {
    return null;
  }

  return {
    cookies: REQUIRED_COOKIE_NAMES.map((name) => cookiesByName.get(name)),
    cookieHeader: buildCookieHeader(cookiesByName),
  };
}

async function tryGetRequiredCookies(context, targetUrl) {
  const cookies = await context.cookies(targetUrl);
  return collectRequiredCookies(cookies);
}

async function waitForCookies(context, targetUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastSeenNames = [];
  log(`[cookies] waiting for required cookies on ${targetUrl}`);

  while (Date.now() < deadline) {
    const cookies = await context.cookies(targetUrl);
    const cookiesByName = new Map(
      cookies
        .filter((cookie) => REQUIRED_COOKIE_NAMES.includes(cookie.name))
        .map((cookie) => [cookie.name, cookie]),
    );

    const foundNames = [...cookiesByName.keys()].sort();
    if (foundNames.join("|") !== lastSeenNames.join("|")) {
      log(`[cookies] found ${foundNames.length}/${REQUIRED_COOKIE_NAMES.length}: ${foundNames.join(", ") || "none"}`);
      lastSeenNames = foundNames;
    }

    const missing = REQUIRED_COOKIE_NAMES.filter((name) => !cookiesByName.has(name));
    if (missing.length === 0) {
      return collectRequiredCookies(cookies);
    }

    await delay(DEFAULTS.pollIntervalMs);
  }

  const missingSummary = REQUIRED_COOKIE_NAMES.filter((name) => !lastSeenNames.includes(name)).join(", ");
  throw new Error(`Missing required cookies after timeout: ${missingSummary || "unknown"}`);
}

async function reloadPage(page, profileLabel, reason) {
  walletLog(profileLabel, `reloading page (${reason})`);
  await page.bringToFront().catch(() => {});
  await page.reload({
    timeout: 60_000,
    waitUntil: "domcontentloaded",
  });
  await shortPause(2_000);
  walletLog(profileLabel, `page reloaded, current URL: ${page.url()}`);
}

async function waitForCookiesWithReloads(context, page, targetUrl, timeoutMs, profileLabel, reloadAttempts = 2) {
  let lastError;

  for (let attempt = 0; attempt <= reloadAttempts; attempt += 1) {
    if (attempt > 0) {
      await reloadPage(page, profileLabel, `missing cookies retry ${attempt}/${reloadAttempts}`);
    }

    const immediateCookies = await tryGetRequiredCookies(context, targetUrl);
    if (immediateCookies) {
      walletLog(profileLabel, `required cookies found immediately on attempt ${attempt + 1}`);
      return immediateCookies;
    }

    try {
      return await waitForCookies(context, targetUrl, timeoutMs);
    } catch (error) {
      lastError = error;

      if (attempt >= reloadAttempts) {
        break;
      }

      walletLog(
        profileLabel,
        `cookies still missing after wait on attempt ${attempt + 1}; retrying with page reload`,
      );
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function persistResults(outputPath, results) {
  const resolvedOutputPath = resolveOutputPath(outputPath);
  await mkdir(dirname(resolvedOutputPath), { recursive: true });
  await writeFile(resolvedOutputPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
}

function resolveErrorOutputPath(jsonOutputPath, explicitErrorOutputPath) {
  if (explicitErrorOutputPath) {
    return explicitErrorOutputPath;
  }

  if (jsonOutputPath.toLowerCase().endsWith(".json")) {
    return jsonOutputPath.slice(0, -5) + ".errors.json";
  }

  return `${jsonOutputPath}.errors.json`;
}

function resolveTxtOutputPath(jsonOutputPath, explicitTxtOutputPath) {
  if (explicitTxtOutputPath) {
    return explicitTxtOutputPath;
  }

  if (jsonOutputPath.toLowerCase().endsWith(".json")) {
    return jsonOutputPath.slice(0, -5) + ".txt";
  }

  return `${jsonOutputPath}.txt`;
}

async function persistCookieLines(txtOutputPath, results) {
  const resolvedTxtOutputPath = resolveOutputPath(txtOutputPath);
  await mkdir(dirname(resolvedTxtOutputPath), { recursive: true });

  const lines = results
    .filter((result) => result.status === "success" && result.cookieHeader)
    .map((result) => result.cookieHeader);

  await writeFile(
    resolvedTxtOutputPath,
    lines.length > 0 ? `${lines.join("\n")}\n` : "",
    "utf8",
  );
}

async function persistErrorResults(errorOutputPath, results) {
  const resolvedErrorOutputPath = resolveOutputPath(errorOutputPath);
  await mkdir(dirname(resolvedErrorOutputPath), { recursive: true });

  const failedResults = results
    .filter((result) => result.status === "error")
    .map((result) => ({
      index: result.index,
      profileId: result.profileId,
      profileName: result.profileName,
      error: result.error,
      closeWarning: result.closeWarning ?? null,
      retriedAt: new Date().toISOString(),
    }));

  await writeFile(resolvedErrorOutputPath, `${JSON.stringify(failedResults, null, 2)}\n`, "utf8");
}

async function promptForMissingOptions(options) {
  if (!options.interactive) {
    return options;
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  let promptValues;

  try {
    process.stdout.write("Nhap thong tin chay batch.\n");

    const startAnswer = await rl.question(`Start index [${options.startIndex}]: `);
    const startIndex = startAnswer.trim() ? parsePositiveInteger(startAnswer.trim(), "start index") : options.startIndex;

    const endAnswer = await rl.question(`End index [${options.endIndex}]: `);
    const endIndex = endAnswer.trim() ? parsePositiveInteger(endAnswer.trim(), "end index") : options.endIndex;

    if (endIndex < startIndex) {
      throw new Error("End index must be greater than or equal to start index");
    }

    const outputAnswer = await rl.question(`JSON output [${options.output}]: `);
    const output = outputAnswer.trim() || options.output;

    const derivedTxtOutput = resolveTxtOutputPath(output, options.txtOutput);
    const txtAnswer = await rl.question(`TXT output [${derivedTxtOutput}]: `);
    const txtOutput = txtAnswer.trim() || derivedTxtOutput;

    const concurrencyAnswer = await rl.question(`Concurrency [${options.concurrency}]: `);
    const concurrency = concurrencyAnswer.trim()
      ? parsePositiveInteger(concurrencyAnswer.trim(), "concurrency")
      : options.concurrency;

    promptValues = {
      endIndex,
      hasExplicitRange: true,
      concurrency,
      limit: endIndex - startIndex + 1,
      output,
      startIndex,
      txtOutput,
    };
  } finally {
    rl.close();
  }

  const okxPassword = options.okxPassword || await promptSecret("OKX wallet password [optional]: ", { allowEmpty: true });

  return {
    ...options,
    ...promptValues,
    okxPassword,
  };
}

function maskValue(value) {
  return "*".repeat(value.length);
}

async function promptSecret(question, { allowEmpty = false } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Cannot prompt for secret input in a non-interactive terminal. Set OKX_PASSWORD instead.");
  }

  return new Promise((resolvePromise, rejectPromise) => {
    let secret = "";

    const cleanup = () => {
      process.stdin.removeListener("keypress", handleKeypress);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
      process.stdout.write("\n");
    };

    const handleKeypress = (_str, key) => {
      if (key?.name === "return" || key?.name === "enter") {
        cleanup();
        if (!allowEmpty && !secret) {
          rejectPromise(new Error("Secret input cannot be empty"));
          return;
        }
        resolvePromise(secret);
        return;
      }

      if (key?.name === "backspace") {
        if (secret.length > 0) {
          secret = secret.slice(0, -1);
          process.stdout.write("\b \b");
        }
        return;
      }

      if (key?.sequence === "\u0003") {
        cleanup();
        rejectPromise(new Error("Secret prompt cancelled"));
        return;
      }

      if (key?.sequence && !key.ctrl && !key.meta) {
        secret += key.sequence;
        process.stdout.write("*");
      }
    };

    process.stdout.write(question);
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("keypress", handleKeypress);
  });
}

async function getOkxPassword(options) {
  if (options.okxPassword) {
    return options.okxPassword;
  }

  if (options.okxPasswordPrompt) {
    return options.okxPasswordPrompt;
  }

  options.okxPasswordPrompt = promptSecret("OKX wallet password: ").then((password) => {
    if (!password) {
      throw new Error("OKX password cannot be empty");
    }
    options.okxPassword = password;
    return password;
  });

  return options.okxPasswordPrompt;
}

async function waitForAnyLocator(locators, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  let lastError;

  while (Date.now() < deadline) {
    for (const locator of locators) {
      try {
        await locator.waitFor({ state: "visible", timeout: 1_000 });
        return locator;
      } catch (error) {
        lastError = error;
      }
    }
  }

  throw new Error(`Timed out waiting for ${description}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function buildTextLocators(page, labels) {
  return labels.map((label) => page.locator(`text=${label}`).first());
}

async function clickByText(page, labels, description, timeoutMs = 30_000, profileLabel = "wallet") {
  walletLog(profileLabel, `waiting for ${description}: ${labels.join(" | ")}`);
  const locator = await waitForAnyLocator(buildTextLocators(page, labels), timeoutMs, description);
  walletLog(profileLabel, `clicking ${description}`);
  await locator.click();
  await shortPause(1_500);
}

async function clickByTextWithReloads(
  page,
  labels,
  description,
  timeoutMs = 30_000,
  profileLabel = "wallet",
  reloadAttempts = 2,
) {
  let lastError;

  for (let attempt = 0; attempt <= reloadAttempts; attempt += 1) {
    try {
      await clickByText(page, labels, description, timeoutMs, profileLabel);
      return;
    } catch (error) {
      lastError = error;

      if (attempt >= reloadAttempts) {
        break;
      }

      walletLog(
        profileLabel,
        `${description} not visible on attempt ${attempt + 1}; retrying after page reload`,
      );
      await reloadPage(page, profileLabel, `${description} retry ${attempt + 1}/${reloadAttempts}`);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function clickLocator(locator, description, profileLabel) {
  walletLog(profileLabel, `clicking ${description}`);
  await locator.click();
  await shortPause(1_500);
}

async function dismissOkxCancelIfPresent(page, profileLabel, stageLabel) {
  const cancelLocator = await findVisibleLocator(getOkxActionLocators(page, "Cancel"));
  if (!cancelLocator) {
    walletLog(profileLabel, `${stageLabel}: Cancel button not visible`);
    return false;
  }

  walletLog(profileLabel, `${stageLabel}: Cancel button visible`);
  await clickLocator(cancelLocator, "OKX cancel button", profileLabel);
  await shortPause(2_000);
  return true;
}

function getOkxActionLocators(page, label) {
  return [
    page.locator(`button[data-testid="okd-button"]:has-text("${label}")`).first(),
    page.locator(`text=${label}`).first(),
  ];
}

async function findVisibleLocator(locators) {
  for (const locator of locators) {
    const visible = await locator.isVisible().catch(() => false);
    if (visible) {
      return locator;
    }
  }

  return null;
}

async function getOkxVisibleActions(page) {
  const connectLocator = await findVisibleLocator(getOkxActionLocators(page, "Connect"));
  const confirmLocator = await findVisibleLocator(getOkxActionLocators(page, "Confirm"));
  const connectedLocator = await findVisibleLocator([page.locator("text=Connected").first()]);

  return {
    connectLocator,
    confirmLocator,
    connectedLocator,
    connectVisible: Boolean(connectLocator),
    confirmVisible: Boolean(confirmLocator),
    connectedVisible: Boolean(connectedLocator),
  };
}

async function ensureOkxUnlocked(context, options, profileLabel) {
  const password = await getOkxPassword(options);
  const walletPage = await context.newPage();

  walletLog(profileLabel, "opening OKX extension home");
  await walletPage.goto(OKX_EXTENSION_HOME_URL, {
    timeout: 60_000,
    waitUntil: "domcontentloaded",
  });

  await shortPause();

  const accountReadyLocator = walletPage.locator("text=Account 01").first();
  const passwordInput = walletPage.locator('input[data-testid="okd-input"][type="password"]').first();

  await dismissOkxCancelIfPresent(walletPage, profileLabel, "before unlock check");

  if (await accountReadyLocator.isVisible().catch(() => false)) {
    walletLog(profileLabel, "OKX already unlocked");
    return walletPage;
  }

  walletLog(profileLabel, "waiting for OKX password input");
  await passwordInput.waitFor({ state: "visible", timeout: 30_000 });
  await passwordInput.fill(password);
  walletLog(profileLabel, `entered OKX password ${maskValue(password)}`);
  await shortPause();

  await clickByText(walletPage, ["Unlock"], "OKX unlock button", 30_000, profileLabel);
  await shortPause(2_000);
  await dismissOkxCancelIfPresent(walletPage, profileLabel, "after unlock");
  await accountReadyLocator.waitFor({ state: "visible", timeout: 30_000 });
  walletLog(profileLabel, "OKX wallet unlocked and Account 01 is visible");

  return walletPage;
}

function findLatestOkxPage(context) {
  const okxPages = context.pages().filter((currentPage) => currentPage.url().startsWith(OKX_EXTENSION_ORIGIN));
  return okxPages.at(-1) ?? null;
}

async function waitForOkxActionPage(context, fallbackPage, timeoutMs = 30_000, profileLabel = "wallet") {
  const deadline = Date.now() + timeoutMs;
  let seenUrls = new Set();

  while (Date.now() < deadline) {
    const candidate = findLatestOkxPage(context) ?? fallbackPage;
    if (candidate) {
      seenUrls.add(candidate.url());
      walletLog(profileLabel, `inspecting OKX page: ${candidate.url() || "about:blank"}`);
      const connectLocator = candidate.locator("text=Connect").first();
      const confirmLocator = candidate.locator("text=Confirm").first();

      const connectVisible = await connectLocator.isVisible().catch(() => false);
      const confirmVisible = await confirmLocator.isVisible().catch(() => false);
      const connectedVisible = await candidate.locator("text=Connected").first().isVisible().catch(() => false);

      if (connectVisible) {
        walletLog(profileLabel, "OKX action page shows Connect");
      }
      if (confirmVisible) {
        walletLog(profileLabel, "OKX action page shows Confirm");
      }
      if (connectedVisible) {
        walletLog(profileLabel, "OKX action page shows Connected");
      }

      if (connectVisible || confirmVisible || connectedVisible) {
        return candidate;
      }
    }

    await delay(500);
  }

  throw new Error(`Timed out waiting for OKX action page. Seen URLs: ${[...seenUrls].join(", ") || "none"}`);
}

async function captureOkxPopup(context, trigger, timeoutMs = 30_000, profileLabel = "wallet") {
  const pagePromise = context.waitForEvent("page", { timeout: timeoutMs }).catch(() => null);
  await trigger();
  const popupPage = await pagePromise;

  if (!popupPage) {
    walletLog(profileLabel, "no new OKX popup page detected after provider click");
    return null;
  }

  try {
    await popupPage.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
  } catch {
    // Best effort only.
  }

  walletLog(profileLabel, `detected popup page: ${popupPage.url() || "about:blank"}`);
  return popupPage;
}

async function isPageClosed(page) {
  if (!page) {
    return true;
  }

  try {
    return page.isClosed();
  } catch {
    return true;
  }
}

async function inspectOkxStage(context, fallbackPage, profileLabel) {
  const candidate = findLatestOkxPage(context) ?? fallbackPage;
  if (!candidate || await isPageClosed(candidate)) {
    return {
      page: null,
      url: "none",
      connectVisible: false,
      confirmVisible: false,
      connectedVisible: false,
    };
  }

  const url = candidate.url() || "about:blank";
  const visibleActions = await getOkxVisibleActions(candidate);
  const connectVisible = visibleActions.connectVisible;
  const confirmVisible = visibleActions.confirmVisible;
  const connectedVisible = visibleActions.connectedVisible;

  walletLog(
    profileLabel,
    `OKX stage url=${url} connect=${connectVisible} confirm=${confirmVisible} connected=${connectedVisible}`,
  );

  return {
    page: candidate,
    url,
    connectVisible,
    confirmVisible,
    connectedVisible,
  };
}

async function waitForOkxStage(context, fallbackPage, profileLabel, timeoutMs, predicate, description) {
  const deadline = Date.now() + timeoutMs;
  let lastStage = null;

  while (Date.now() < deadline) {
    const stage = await inspectOkxStage(context, fallbackPage, profileLabel);
    lastStage = stage;

    if (predicate(stage)) {
      return stage;
    }

    await delay(750);
  }

  throw new Error(
    `Timed out waiting for ${description}. Last stage: ${lastStage ? JSON.stringify({
      url: lastStage.url,
      connectVisible: lastStage.connectVisible,
      confirmVisible: lastStage.confirmVisible,
      connectedVisible: lastStage.connectedVisible,
    }) : "none"}`,
  );
}

async function waitForOptionalOkxStage(context, fallbackPage, profileLabel, description) {
  const attempts = 3;
  const intervalMs = 3_000;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    walletLog(profileLabel, `${description}: follow-up check ${attempt}/${attempts}`);
    const stage = await inspectOkxStage(context, fallbackPage, profileLabel);
    if (stage.connectedVisible || stage.connectVisible || stage.confirmVisible) {
      walletLog(profileLabel, `detected optional ${description}`);
      return stage;
    }

    if (attempt < attempts) {
      await delay(intervalMs);
    }
  }

  walletLog(profileLabel, `no optional ${description} detected after ${attempts} checks`);
  return null;
}

async function runOkxActionRound(context, currentPage, profileLabel, roundNumber) {
  const safePage = currentPage ?? findLatestOkxPage(context);
  if (!safePage || await isPageClosed(safePage)) {
    walletLog(profileLabel, `action round ${roundNumber}: no active OKX page`);
    return {
      page: null,
      actionTaken: false,
      connectedVisible: false,
    };
  }

  await safePage.bringToFront().catch(() => {});
  await shortPause();

  const visibleActions = await getOkxVisibleActions(safePage);
  walletLog(
    profileLabel,
    `action round ${roundNumber}: connectVisible=${visibleActions.connectVisible} confirmVisible=${visibleActions.confirmVisible} connectedVisible=${visibleActions.connectedVisible}`,
  );

  if (visibleActions.connectedVisible) {
    walletLog(profileLabel, `action round ${roundNumber}: already connected`);
    return {
      page: safePage,
      actionTaken: false,
      connectedVisible: true,
    };
  }

  if (visibleActions.confirmVisible && visibleActions.confirmLocator) {
    await clickLocator(visibleActions.confirmLocator, `OKX confirm button (round ${roundNumber})`, profileLabel);
    await shortPause(2_000);
    return {
      page: safePage,
      actionTaken: true,
      connectedVisible: false,
    };
  }

  if (visibleActions.connectVisible && visibleActions.connectLocator) {
    await clickLocator(visibleActions.connectLocator, `OKX connect button (round ${roundNumber})`, profileLabel);
    await shortPause(2_000);
    return {
      page: safePage,
      actionTaken: true,
      connectedVisible: false,
    };
  }

  walletLog(profileLabel, `action round ${roundNumber}: no Connect/Confirm button visible`);
  return {
    page: safePage,
    actionTaken: false,
    connectedVisible: false,
  };
}

async function connectWalletOnAxis(page, context, walletPage, options, profileLabel) {
  walletLog(profileLabel, "starting Axis wallet login flow");

  walletLog(profileLabel, "bringing Axis tab to front");
  await page.bringToFront();
  await shortPause();
  walletLog(profileLabel, `Axis page URL before login: ${page.url()}`);
  await clickByTextWithReloads(page, ["Log in", "Login"], "Axis log in button", 30_000, profileLabel);
  await shortPause(2_000);

  await clickByText(page, ["Continue with Wallet"], "Continue with Wallet button", 30_000, profileLabel);
  await shortPause(2_000);

  const providerLocator = await waitForAnyLocator(
    buildTextLocators(page, ["OKX Wallet"]),
    30_000,
    "OKX Wallet provider",
  );
  walletLog(profileLabel, "clicking OKX Wallet provider");
  const popupPage = await captureOkxPopup(context, async () => {
    await providerLocator.click();
  }, 30_000, profileLabel);
  await shortPause(2_000);

  const preferredActionPage = popupPage ?? walletPage ?? findLatestOkxPage(context);
  if (preferredActionPage) {
    walletLog(profileLabel, "bringing OKX action page to front");
    await preferredActionPage.bringToFront().catch(() => {});
    await shortPause();
  }
  walletLog(profileLabel, "waiting for OKX action page after choosing provider");
  const actionPage = await waitForOkxActionPage(context, preferredActionPage, 30_000, profileLabel);
  await actionPage.bringToFront().catch(() => {});
  await shortPause();

  if (popupPage && walletPage && walletPage !== popupPage && !walletPage.isClosed()) {
    walletLog(profileLabel, "closing OKX extension home tab and keeping popup page");
    await walletPage.close().catch(() => {});
  }

  let finalActionPage = actionPage;

  for (let round = 1; round <= 2; round += 1) {
    const roundResult = await runOkxActionRound(context, finalActionPage, profileLabel, round);
    finalActionPage = roundResult.page ?? finalActionPage;

    if (roundResult.connectedVisible) {
      walletLog(profileLabel, `action round ${round}: connected, stopping popup actions`);
      break;
    }

    if (!roundResult.actionTaken) {
      walletLog(profileLabel, `action round ${round}: no action taken, continue to cookie check`);
      break;
    }

    if (round === 2) {
      walletLog(profileLabel, "completed maximum popup action rounds, continue to cookie check");
      break;
    }

    walletLog(profileLabel, "waiting for a possible follow-up OKX popup/action");
    const followUpStage = await waitForOptionalOkxStage(
      context,
      finalActionPage,
      profileLabel,
      "follow-up OKX action stage",
    );

    if (!followUpStage) {
      walletLog(profileLabel, "no follow-up popup detected, continue to cookie check");
      break;
    }

    finalActionPage = followUpStage.page ?? finalActionPage;
  }

  if (!options.keepOpen && finalActionPage && !(await isPageClosed(finalActionPage))) {
    await finalActionPage.close().catch(() => {});
  }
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

    if (options.concurrency > 1) {
      const startDelayMs = randomIntBetween(5_000, 15_000);
      log(
        `[profile ${profile.index}] concurrency=${options.concurrency}, waiting ${startDelayMs}ms before opening profile`,
      );
      await delay(startDelayMs);
    }

    const startData = await startProfile(options.apiBase, profile.id);
    const endpoint = normalizeRemoteDebuggingAddress(startData.remote_debugging_address);
    log(`[profile ${profile.index}] attached endpoint ${endpoint}`);

    browser = await connectToBrowser(endpoint);
    const { context, page } = await getOrCreatePage(browser, options.targetUrl);

    log(`[profile ${profile.index}] navigating to target page`);
    await page.goto(options.targetUrl, {
      timeout: 60_000,
      waitUntil: "domcontentloaded",
    });

    let cookieResult = await tryGetRequiredCookies(context, options.targetUrl);

    if (!cookieResult) {
      const profileLabel = `profile ${profile.index}`;
      log(`[profile ${profile.index}] cookies missing, starting wallet connect flow`);
      const walletPage = await ensureOkxUnlocked(context, options, profileLabel);
      if (walletPage && !walletPage.isClosed()) {
        log(`[profile ${profile.index}] wallet unlocked, closing extension home tab`);
        await walletPage.close().catch(() => {});
      }
      log(`[profile ${profile.index}] wallet unlocked, returning to Axis tab`);
      await page.bringToFront();
      await shortPause();
      await connectWalletOnAxis(page, context, null, options, profileLabel);
      log(`[profile ${profile.index}] waiting for cookies after wallet connect`);
      cookieResult = await waitForCookiesWithReloads(
        context,
        page,
        options.targetUrl,
        options.timeoutMs,
        profileLabel,
      );
    } else {
      log(`[profile ${profile.index}] required cookies already present`);
    }

    const { cookies, cookieHeader } = cookieResult;
    log(`[profile ${profile.index}] success with cookies: ${summarizeFoundCookies(cookies)}`);

    result.status = "success";
    result.cookieHeader = cookieHeader;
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
        log(`[profile ${profile.index}] closing profile`);
        await closeProfile(options.apiBase, profile.id);
      } catch (error) {
        const closeError = error instanceof Error ? error.message : String(error);
        log(`[profile ${profile.index}] close warning: ${closeError}`);

        if (result.status === "success") {
          result.closeWarning = closeError;
        } else {
          result.closeWarning = closeError;
        }
      }
    }
  }

  return result;
}

async function runProfiles(profiles, options, onResult) {
  const results = new Array(profiles.length);
  let nextCursor = 0;

  async function worker() {
    while (true) {
      const currentIndex = nextCursor;
      nextCursor += 1;

      if (currentIndex >= profiles.length) {
        return;
      }

      const result = await processProfile(profiles[currentIndex], options);
      results[currentIndex] = result;
      await onResult(results.filter(Boolean));
    }
  }

  const workerCount = Math.min(options.concurrency, profiles.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function main() {
  const parsedOptions = parseArgs(process.argv.slice(2));
  const options = await promptForMissingOptions(parsedOptions);
  const txtOutputPath = resolveTxtOutputPath(options.output, options.txtOutput);
  const errorOutputPath = resolveErrorOutputPath(options.output, options.errorOutput);
  log(
    options.retryErrorsFrom
      ? `[init] retrying failed profiles from ${resolveOutputPath(options.retryErrorsFrom)} with concurrency ${options.concurrency}`
      : `[init] loading profiles ${options.startIndex}-${options.startIndex + options.limit - 1} from ${options.apiBase} with concurrency ${options.concurrency}`,
  );

  const profiles = await selectProfiles(options);
  if (profiles.length === 0) {
    throw new Error("No profiles returned by GPM");
  }

  log(`[init] collected ${profiles.length} profiles`);

  let persistQueue = Promise.resolve();
  const results = await runProfiles(profiles, options, async (partialResults) => {
    persistQueue = persistQueue.then(async () => {
      await persistResults(options.output, partialResults);
      await persistCookieLines(txtOutputPath, partialResults);
      await persistErrorResults(errorOutputPath, partialResults);
    });
    await persistQueue;
  });

  log(`[done] wrote ${results.length} results to ${resolveOutputPath(options.output)}`);
  log(`[done] wrote ${results.filter((result) => result.status === "success").length} cookie lines to ${resolveOutputPath(txtOutputPath)}`);
  log(`[done] wrote ${results.filter((result) => result.status === "error").length} failed profiles to ${resolveOutputPath(errorOutputPath)}`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Fatal: ${message}\n`);
  process.exitCode = 1;
});
