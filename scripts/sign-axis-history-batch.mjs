import { chromium } from "playwright-core";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import {
  configureLogger as configureAxisLoginLogger,
  DEFAULT_OKX_EXTENSION_ID,
  normalizeOkxExtensionId,
  prepareOkxWalletBeforeAxis,
} from "./axis-login.mjs";
import { loadEnvConfig } from "./env-config.mjs";
import { DEFAULT_GPM_API_BASE, resolveGpmApiBase } from "./gpm-api-base.mjs";
import {
  HISTORY_MISSING_ATTEMPT_TIMEOUT_MS,
  HISTORY_MISSING_RELOAD_COUNT,
  HISTORY_RATE_LIMIT_RETRY_COUNT,
  recoverMissingHistory,
  recoverHistoryRateLimit,
} from "./history-rate-limit-recovery.mjs";

const PROFILE_ERROR_CODES = new Set([
  "gpm_start_failed",
  "cdp_attach_failed",
  "portfolio_open_failed",
  "history_tab_missing",
  "history_table_missing",
  "history_rate_limited",
  "okx_prepare_failed",
  "session_not_ready",
  "pagination_broken",
]);
const PROFILE_ABORT_TASK_ERROR_CODES = new Set([
  "insufficient_gas",
]);

const DEFAULTS = {
  apiBase: DEFAULT_GPM_API_BASE,
  concurrency: 1,
  endIndex: 200,
  errorOutput: "",
  limit: 200,
  output: "axis-sign-tasks.json",
  perPage: 100,
  sort: 2,
  startIndex: 1,
  targetUrl: "https://hub.axisrobotics.ai/?tab=portfolio",
  timeoutMs: 45_000,
};

const HISTORY_READY_TIMEOUT_MS = 20_000;
const HISTORY_PAGE_CHANGE_TIMEOUT_MS = 20_000;
const HISTORY_RECOVERY_WAIT_MS = 10_000;
const SIGN_APPROVE_WAIT_MS = 10_000;
const SIGN_LOADING_WAIT_MS = 5_000;
const SIGN_COMPLETE_WAIT_MS = 15_000;
const SIGN_POST_APPROVE_POLL_INTERVAL_MS = 1_000;
const MODAL_DISMISS_TIMEOUT_MS = 5_000;
const MAX_SIGN_ATTEMPTS = 3;
const MAX_HISTORY_RECOVERY_NAV_ATTEMPTS = 2;
const RETRY_AFTER_OTHER_TASKS = 3;
const RETRY_IDLE_WAIT_MS = 5_000;

const LOG_STATE = {
  filePath: "",
  pendingWrite: Promise.resolve(),
};

function parseArgs(argv) {
  const options = {
    apiBase: DEFAULTS.apiBase,
    concurrency: DEFAULTS.concurrency,
    endIndex: DEFAULTS.endIndex,
    envFile: "",
    errorOutput: DEFAULTS.errorOutput,
    hasExplicitLimit: false,
    hasExplicitApiBase: false,
    hasExplicitRange: false,
    interactive: argv.length === 0,
    keepOpen: false,
    limit: DEFAULTS.limit,
    okxExtensionId: normalizeOkxExtensionId(process.env.OKX_EXTENSION_ID ?? DEFAULT_OKX_EXTENSION_ID),
    okxPassword: process.env.OKX_PASSWORD ?? "",
    output: DEFAULTS.output,
    retryErrorsFrom: "",
    sort: DEFAULTS.sort,
    skipEnvFile: false,
    startIndex: DEFAULTS.startIndex,
    targetUrl: DEFAULTS.targetUrl,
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
      case "--env-file":
        options.envFile = requireValue(argv[++index], "--env-file");
        break;
      case "--start-index":
        options.hasExplicitRange = true;
        options.startIndex = parsePositiveInteger(argv[++index], "--start-index");
        break;
      case "--end-index":
        options.hasExplicitRange = true;
        options.endIndex = parsePositiveInteger(argv[++index], "--end-index");
        break;
      case "--output":
        options.output = requireValue(argv[++index], "--output");
        break;
      case "--target-url":
        options.targetUrl = requireValue(argv[++index], "--target-url");
        break;
      case "--timeout-ms":
        options.timeoutMs = parsePositiveInteger(argv[++index], "--timeout-ms");
        break;
      case "--api-base":
        options.hasExplicitApiBase = true;
        options.apiBase = requireValue(argv[++index], "--api-base").replace(/\/$/, "");
        break;
      case "--okx-extension-id":
        options.okxExtensionId = normalizeOkxExtensionId(
          requireValue(argv[++index], "--okx-extension-id"),
          "--okx-extension-id",
        );
        break;
      case "--okx-password":
        options.okxPassword = requireValue(argv[++index], "--okx-password");
        break;
      case "--retry-errors-from":
        options.retryErrorsFrom = requireValue(argv[++index], "--retry-errors-from");
        options.interactive = false;
        break;
      case "--keep-open":
        options.keepOpen = true;
        break;
      case "--skip-env-file":
        options.skipEnvFile = true;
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
  node scripts/sign-axis-history-batch.mjs [options]

Options:
  --limit <number>       Number of profiles to process. Default: ${DEFAULTS.limit}
  --concurrency <n>      Number of profiles to process in parallel. Default: ${DEFAULTS.concurrency}
  --error-output <path>  Output JSON path for partial/error profiles. Default: derived from --output
  --env-file <path>      ENV config file. Default: axis-cookies.env
  --start-index <n>      1-based start index in the sorted profile list. Default: ${DEFAULTS.startIndex}
  --end-index <n>        1-based end index in the sorted profile list. Default: ${DEFAULTS.endIndex}
  --output <path>        Output JSON path. Default: ${DEFAULTS.output}
  --target-url <url>     Portfolio page to open before signing. Default: ${DEFAULTS.targetUrl}
  --timeout-ms <number>  Recovery/navigation timeout per profile. Default: ${DEFAULTS.timeoutMs}
  --api-base <url>       GPM API base URL. Default: auto-detect from GPMLogin (fallback: ${DEFAULTS.apiBase})
  --okx-extension-id <id>
                        OKX Wallet extension ID. Default: ${DEFAULT_OKX_EXTENSION_ID}
  --okx-password <text>  OKX password. Prefer OKX_PASSWORD in the ENV file
  --retry-errors-from <path>
                        Re-run partial/error profiles from a previous error JSON file
  --keep-open            Do not close the profile after processing
  --skip-env-file        Use inherited environment and CLI flags only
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

function getAppBaseDir() {
  const execDir = dirname(process.execPath);
  const entryDir = process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd();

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

function formatRunTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");

  return [
    pad(date.getDate()),
    pad(date.getMonth() + 1),
    date.getFullYear(),
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join("-");
}

function resolveErrorOutputPath(jsonOutputPath, explicitErrorOutputPath) {
  if (explicitErrorOutputPath) {
    return explicitErrorOutputPath;
  }

  if (jsonOutputPath.toLowerCase().endsWith(".json")) {
    return `${jsonOutputPath.slice(0, -5)}.errors.json`;
  }

  return `${jsonOutputPath}.errors.json`;
}

function resolveInsufficientGasTxtOutputPath(jsonOutputPath) {
  if (jsonOutputPath.toLowerCase().endsWith(".json")) {
    return `${jsonOutputPath.slice(0, -5)}.insufficient-gas.txt`;
  }

  return `${jsonOutputPath}.insufficient-gas.txt`;
}

function buildRunOutputPaths(outputPath, explicitErrorOutputPath, timestamp) {
  const resolvedJsonOutputPath = resolveOutputPath(outputPath);
  const jsonPathInfo = parse(resolvedJsonOutputPath);
  const runDirPath = join(jsonPathInfo.dir, `${jsonPathInfo.name}-${timestamp}`);
  const errorBaseName = parse(explicitErrorOutputPath || resolveErrorOutputPath(outputPath, "")).base;
  const insufficientGasBaseName = parse(resolveInsufficientGasTxtOutputPath(outputPath)).base;

  return {
    runDirPath,
    outputPath: join(runDirPath, jsonPathInfo.base),
    errorOutputPath: join(runDirPath, errorBaseName),
    insufficientGasTxtOutputPath: join(runDirPath, insufficientGasBaseName),
  };
}

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stderr.write(line);
  queueLogWrite(line);
}

function profileLog(profileLabel, message) {
  log(`[${profileLabel}] ${message}`);
}

function configureLogFile(filePath) {
  LOG_STATE.filePath = filePath ? resolveOutputPath(filePath) : "";
}

function queueLogWrite(line) {
  if (!LOG_STATE.filePath) {
    return;
  }

  const targetPath = LOG_STATE.filePath;
  LOG_STATE.pendingWrite = LOG_STATE.pendingWrite
    .then(() => appendFile(targetPath, line, "utf8"))
    .catch(() => {});
}

async function flushLogs() {
  await LOG_STATE.pendingWrite;
}

async function delay(ms) {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function shortPause(ms = 1_500) {
  await delay(ms);
}

function randomIntBetween(min, max) {
  if (min >= max) {
    return min;
  }

  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function computeStaggeredStartDelay(workerIndex, workerCount) {
  const minDelayMs = 5_000;
  const maxDelayMs = 15_000;

  if (workerCount <= 1) {
    return {
      startDelayMs: 0,
      slotStartMs: 0,
      slotEndMs: 0,
    };
  }

  const totalWindowMs = maxDelayMs - minDelayMs;
  const slotStartMs = minDelayMs + Math.floor((totalWindowMs * workerIndex) / workerCount);
  const slotEndMs = minDelayMs + Math.floor((totalWindowMs * (workerIndex + 1)) / workerCount);
  const effectiveSlotEndMs = Math.max(slotStartMs, slotEndMs - 1);

  return {
    startDelayMs: randomIntBetween(slotStartMs, effectiveSlotEndMs),
    slotStartMs,
    slotEndMs: effectiveSlotEndMs,
  };
}

function createTaggedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function getErrorCode(error, fallback = "unexpected_error") {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }

  return fallback;
}

function toErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function attachTaskResultToError(error, taskResult) {
  if (error && typeof error === "object") {
    error.taskResult = {
      ...taskResult,
    };
  }

  return error;
}

async function fetchJson(url, timeoutMs = 30_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    try {
      const response = await fetch(url, {
        method: "GET",
        signal: controller.signal,
      });

      const text = await response.text();
      let json;

      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`Invalid JSON from ${url}: ${text.slice(0, 500)}`);
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from ${url}: ${JSON.stringify(json)}`);
      }

      return json;
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new Error(
          `Timed out after ${timeoutMs}ms while calling GPM local API at ${url}. Open GPMLogin and make sure the local API is ready.`,
        );
      }

      const errorCode = error?.cause?.code;
      const fetchFailed = error instanceof TypeError && error.message === "fetch failed";
      if (fetchFailed || ["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH"].includes(errorCode)) {
        const suffix = errorCode ? ` (${errorCode})` : "";
        throw new Error(`Cannot connect to GPM local API at ${url}${suffix}. Open GPMLogin first, then try again.`);
      }

      throw error;
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function assertGpmApiReady(apiBase, sort = DEFAULTS.sort) {
  const url = new URL("/api/v3/profiles", apiBase);
  url.searchParams.set("page", "1");
  url.searchParams.set("per_page", "1");
  url.searchParams.set("sort", String(sort));
  await fetchJson(url.toString(), 10_000);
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

async function loadRetryProfiles(retryErrorsFromPath) {
  const rawContent = await readFile(resolveOutputPath(retryErrorsFromPath), "utf8");
  let parsed;

  try {
    parsed = JSON.parse(rawContent);
  } catch {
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

async function getOrCreatePage(browser, targetUrl) {
  const context = browser.contexts()[0];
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

async function persistResults(outputPath, results) {
  const resolvedOutputPath = resolveOutputPath(outputPath);
  await mkdir(dirname(resolvedOutputPath), { recursive: true });
  await writeFile(resolvedOutputPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
}

async function persistErrorResults(errorOutputPath, results) {
  const resolvedErrorOutputPath = resolveOutputPath(errorOutputPath);
  await mkdir(dirname(resolvedErrorOutputPath), { recursive: true });

  const failedResults = results
    .filter((result) => result.status !== "success")
    .map((result) => ({
      ...result,
      retriedAt: new Date().toISOString(),
    }));

  await writeFile(resolvedErrorOutputPath, `${JSON.stringify(failedResults, null, 2)}\n`, "utf8");
}

function getInsufficientGasTask(result) {
  if (!result || !Array.isArray(result.tasks)) {
    return null;
  }

  return result.tasks.find((task) => task?.errorCode === "insufficient_gas") ?? null;
}

async function persistInsufficientGasTxt(insufficientGasTxtOutputPath, results) {
  const resolvedTxtOutputPath = resolveOutputPath(insufficientGasTxtOutputPath);
  await mkdir(dirname(resolvedTxtOutputPath), { recursive: true });

  const lines = results
    .map((result) => {
      const gasTask = getInsufficientGasTask(result);
      if (!gasTask && result?.errorCode !== "insufficient_gas") {
        return null;
      }

      const profileName = normalizeWhitespace(result.profileName || result.profileId || `profile-${result.index}`);
      const taskSuffix = gasTask?.taskId
        ? ` task ${gasTask.taskId}${gasTask.taskName ? ` (${normalizeWhitespace(gasTask.taskName)})` : ""}.`
        : "";

      return `${profileName}: het gas, vui long tu nap gas vao vi roi chay lai sign task.${taskSuffix}`;
    })
    .filter(Boolean);

  await writeFile(
    resolvedTxtOutputPath,
    lines.length > 0 ? `${lines.join("\n")}\n` : "",
    "utf8",
  );
}

async function promptForMissingOptions(options) {
  if (!options.interactive) {
    return options;
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    process.stdout.write("Nhap thong tin chay sign task.\n");

    const startAnswer = await rl.question(`Start index [${options.startIndex}]: `);
    const startIndex = startAnswer.trim() ? parsePositiveInteger(startAnswer.trim(), "start index") : options.startIndex;

    const endAnswer = await rl.question(`End index [${options.endIndex}]: `);
    const endIndex = endAnswer.trim() ? parsePositiveInteger(endAnswer.trim(), "end index") : options.endIndex;

    if (endIndex < startIndex) {
      throw new Error("End index must be greater than or equal to start index");
    }

    const outputAnswer = await rl.question(`JSON output [${options.output}]: `);
    const output = outputAnswer.trim() || options.output;

    const concurrencyAnswer = await rl.question(`Concurrency [${options.concurrency}]: `);
    const concurrency = concurrencyAnswer.trim()
      ? parsePositiveInteger(concurrencyAnswer.trim(), "concurrency")
      : options.concurrency;

    return {
      ...options,
      concurrency,
      endIndex,
      hasExplicitRange: true,
      limit: endIndex - startIndex + 1,
      output,
      startIndex,
    };
  } finally {
    rl.close();
  }
}

function normalizeWhitespace(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function toXPathLiteral(value) {
  const normalized = String(value);
  if (!normalized.includes("'")) {
    return `'${normalized}'`;
  }

  if (!normalized.includes('"')) {
    return `"${normalized}"`;
  }

  return `concat(${normalized.split("'").map((segment, index) => (
    index === 0 ? `'${segment}'` : `, "'", '${segment}'`
  )).join("")})`;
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

  throw new Error(`Timed out waiting for ${description}: ${toErrorMessage(lastError)}`);
}

async function waitForVisibleLocator(locators, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const locator = await findVisibleLocator(locators);
    if (locator) {
      return locator;
    }

    await delay(500);
  }

  return null;
}

async function waitForEnabledLocator(locators, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const locator = await findVisibleLocator(locators);
    if (locator && !await isLocatorDisabled(locator)) {
      return locator;
    }

    await delay(250);
  }

  return null;
}

async function clickLocator(locator, description, profileLabel, pauseMs = 1_500) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  profileLog(profileLabel, `clicking ${description}`);
  await locator.click();
  if (pauseMs > 0) {
    await shortPause(pauseMs);
  }
}

async function reloadPage(page, profileLabel, reason) {
  profileLog(profileLabel, `reloading page (${reason})`);
  await page.bringToFront().catch(() => {});
  await page.reload({
    timeout: 60_000,
    waitUntil: "domcontentloaded",
  });
  await shortPause(2_000);
  profileLog(profileLabel, `page reloaded, current URL: ${page.url()}`);
}

async function openPortfolioPage(page, targetUrl, profileLabel, reason = "open portfolio") {
  profileLog(profileLabel, `opening portfolio page (${reason}) -> ${targetUrl}`);
  await page.bringToFront().catch(() => {});

  try {
    await page.goto(targetUrl, {
      timeout: 60_000,
      waitUntil: "domcontentloaded",
    });
  } catch (error) {
    throw createTaggedError(
      "portfolio_open_failed",
      `Failed to open ${targetUrl} while ${reason}: ${toErrorMessage(error)}`,
    );
  }

  await shortPause(2_000);
  profileLog(profileLabel, `portfolio page opened, current URL: ${page.url()}`);
}

function getHistoryTabLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^History$/i }).first(),
    page.locator('[role="tab"]').filter({ hasText: /^History$/i }).first(),
    page.locator("text=/^History$/i").first(),
  ];
}

function getPointsTabLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^Points$/i }).first(),
    page.locator('[role="tab"]').filter({ hasText: /^Points$/i }).first(),
    page.locator("text=/^Points$/i").first(),
  ];
}

function getHistoryRateLimitLocators(page) {
  return [
    page.getByText(/Request failed\s*\(status code:\s*429\)/i).first(),
    page.locator("text=/Request failed.*status code:\\s*429/i").first(),
  ];
}

function getHistoryNextButtonLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^Next$/i }).last(),
    page.locator('[role="button"]').filter({ hasText: /^Next$/i }).last(),
    page.locator("text=/^Next$/i").last(),
  ];
}

function getApproveModalLocators(page) {
  return [
    page.locator("text=/^Approve transaction$/i").first(),
    page.locator("text=/Approve transaction/i").first(),
  ];
}

function getApproveButtonLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^Approve$/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /^Approve$/i }).first(),
  ];
}

function getApprovalLoadingLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^Loading\.{0,3}$/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /^Loading\.{0,3}$/i }).first(),
  ];
}

function getTransactionCompleteLocators(page) {
  return [
    page.locator("text=/^Transaction complete!?$/i").first(),
    page.locator("text=/Transaction complete/i").first(),
  ];
}

function getInsufficientGasLocators(page) {
  return [
    page.locator("text=/insufficient funds for gas/i").first(),
    page.locator("text=/overshot/i").first(),
  ];
}

function getRetryTransactionLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^Retry transaction$/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /^Retry transaction$/i }).first(),
    page.locator("text=/^Retry transaction$/i").first(),
  ];
}

function getAllDoneButtonLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^All Done$/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /^All Done$/i }).first(),
  ];
}

function getCloseModalLocators(page) {
  return [
    page.locator('button[aria-label="close modal" i]').first(),
    page.locator('button[aria-label="Close"]').first(),
    page.locator('button[aria-label="close"]').first(),
    page.locator("button").filter({ hasText: /^Close$/i }).first(),
    page.locator("button").filter({ hasText: /^[xX]$/ }).first(),
  ];
}

function getSessionNotReadyLocators(page) {
  return [
    page.locator("button").filter({ hasText: /^Continue with Wallet$/i }).first(),
    page.locator("text=/^Continue with Wallet$/i").first(),
    page.locator("button").filter({ hasText: /^Log in$/i }).first(),
    page.locator("text=/^Log in$/i").first(),
  ];
}

function getHistoryHeaderLocators(page) {
  return [
    page.locator("text=/^ID$/i").first(),
    page.locator("text=/^TASK$/i").first(),
    page.locator("text=/^ACTION$/i").first(),
  ];
}

function getPaginationIndicatorLocators(page) {
  return [
    page.locator("text=/^Page\\s+\\d+\\s*\\/\\s*\\d+$/i").first(),
  ];
}

async function isSessionNotReady(page) {
  const locator = await findVisibleLocator(getSessionNotReadyLocators(page));
  return Boolean(locator);
}

async function isHistoryRateLimited(page) {
  const locator = await findVisibleLocator(getHistoryRateLimitLocators(page));
  return Boolean(locator);
}

async function hasHistoryHeaders(page) {
  const [idVisible, taskVisible, actionVisible] = await Promise.all(
    getHistoryHeaderLocators(page).map((locator) => locator.isVisible().catch(() => false)),
  );

  return idVisible || taskVisible || actionVisible;
}

async function readLocatorText(locator) {
  return normalizeWhitespace(await locator.innerText().catch(() => ""));
}

async function readPaginationLabel(page) {
  const locator = await findVisibleLocator(getPaginationIndicatorLocators(page));
  if (!locator) {
    return "";
  }

  return readLocatorText(locator);
}

async function isLocatorDisabled(locator) {
  if (!locator) {
    return true;
  }

  const disabled = await locator.isDisabled().catch(() => false);
  if (disabled) {
    return true;
  }

  return locator.evaluate((element) => {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    return element.getAttribute("aria-disabled") === "true"
      || element.hasAttribute("disabled")
      || /\bdisabled\b/i.test(element.className || "");
  }).catch(() => false);
}

function normalizeTxHash(value) {
  const normalized = normalizeWhitespace(value);
  if (!normalized || normalized === "-" || normalized === "—" || normalized === "–" || normalized === "â€”") {
    return null;
  }

  return normalized;
}

function getTaskRowLocator(page, taskId) {
  return page.locator(
    `xpath=(//div[(contains(concat(' ', normalize-space(@class), ' '), ' axis-list-item ') or contains(concat(' ', normalize-space(@class), ' '), ' transition-colors ')) and starts-with(normalize-space(.), ${toXPathLiteral(taskId)})] | //tr[normalize-space(./*[self::td or self::th][1])=${toXPathLiteral(taskId)}])[1]`,
  );
}

async function readRowCellTexts(row) {
  return row.evaluate((element) => {
    const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
    const childTexts = Array.from(element.children)
      .map((child) => normalize(child.textContent))
      .filter(Boolean);

    return childTexts.length > 0 ? childTexts : [normalize(element.textContent)];
  }).catch(() => []);
}

async function readRowDetailsFromLocator(row) {
  const visible = await row.isVisible().catch(() => false);
  if (!visible) {
    return null;
  }

  const texts = await readRowCellTexts(row);
  if (texts.length < 2) {
    return null;
  }

  const taskIdIndex = texts.findIndex((text) => /^\d{5,}$/.test(text));
  const taskIdMatch = taskIdIndex >= 0 ? texts[taskIdIndex].match(/\d+/) : null;
  if (!taskIdMatch) {
    return null;
  }

  const actionButton = await findVisibleLocator([
    row.locator("button").filter({ hasText: /^(Sign|Retry)$/i }).first(),
    row.locator('[role="button"]').filter({ hasText: /^(Sign|Retry)$/i }).first(),
    row.locator("a").filter({ hasText: /^(Sign|Retry)$/i }).first(),
    row.locator("text=/^(Sign|Retry)$/i").last(),
  ]);
  const actionVisible = Boolean(actionButton);
  const actionButtonText = actionButton ? await readLocatorText(actionButton) : "";
  const actionText = texts.at(-1) ?? "";
  const signedVisible = /signed/i.test(actionText)
    || await row.locator("text=/^Signed$/i").first().isVisible().catch(() => false);

  return {
    actionButton,
    actionButtonText,
    actionText,
    actionVisible,
    rawCells: texts,
    row,
    retryVisible: /^Retry$/i.test(actionButtonText),
    signVisible: /^Sign$/i.test(actionButtonText),
    signed: signedVisible,
    taskId: taskIdMatch[0],
    taskName: texts[taskIdIndex + 1] ?? texts[1] ?? "",
    txHash: normalizeTxHash(texts[taskIdIndex + 4] ?? texts[4] ?? ""),
  };
}

async function readTaskRowState(page, taskId) {
  const row = getTaskRowLocator(page, taskId);
  return readRowDetailsFromLocator(row);
}

async function readHistoryRows(page) {
  const divRowLocators = page.locator("div.axis-list-item.axis-list-item-hoverable, div.flex.transition-colors");
  const divRowCount = await divRowLocators.count();
  const rowLocators = divRowCount > 0
    ? divRowLocators
    : page.locator("xpath=//tr[./*[self::td or self::th]]");
  const rowCount = divRowCount > 0 ? divRowCount : await rowLocators.count();
  const rows = [];

  for (let index = 0; index < rowCount; index += 1) {
    const details = await readRowDetailsFromLocator(rowLocators.nth(index));
    if (!details) {
      continue;
    }

    rows.push({
      actionButtonText: details.actionButtonText,
      actionText: details.actionText,
      actionVisible: details.actionVisible,
      retryVisible: details.retryVisible,
      signVisible: details.signVisible,
      signed: details.signed,
      taskId: details.taskId,
      taskName: details.taskName,
      txHash: details.txHash,
    });
  }

  return rows;
}

function buildHistoryPageSignature(rows, paginationLabel) {
  const taskSignature = rows.length > 0
    ? rows.map((row) => `${row.taskId}:${row.signed ? "signed" : row.actionButtonText || row.actionText}`).join("|")
    : "empty";

  return `${paginationLabel || "no-page-label"}|${taskSignature}`;
}

async function waitForHistorySnapshot(page, profileLabel, timeoutMs = HISTORY_READY_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let headersSeen = false;

  while (Date.now() < deadline) {
    if (await isHistoryRateLimited(page)) {
      throw createTaggedError(
        "history_rate_limited",
        "Axis History request failed with status code 429.",
      );
    }

    if (await isSessionNotReady(page)) {
      throw createTaggedError(
        "session_not_ready",
        "Axis session is not ready; the page shows login/connect controls instead of the History tab.",
      );
    }

    headersSeen = headersSeen || await hasHistoryHeaders(page);
    const rows = await readHistoryRows(page);
    const paginationLabel = await readPaginationLabel(page);

    if (rows.length > 0) {
      return {
        paginationLabel,
        rows,
        signature: buildHistoryPageSignature(rows, paginationLabel),
      };
    }

    await delay(1_000);
  }

  if (headersSeen) {
    const paginationLabel = await readPaginationLabel(page);
    return {
      paginationLabel,
      rows: [],
      signature: buildHistoryPageSignature([], paginationLabel),
    };
  }

  throw createTaggedError("history_table_missing", "History table did not load after opening the Portfolio history tab.");
}

async function openHistoryTabWithRateLimitRecovery(page, profileLabel, timeoutMs = HISTORY_READY_TIMEOUT_MS) {
  await page.bringToFront().catch(() => {});

  const attemptHistory = async () => {
    const historyTab = await waitForVisibleLocator(getHistoryTabLocators(page), timeoutMs);
    if (!historyTab) {
      if (await isSessionNotReady(page)) {
        throw createTaggedError(
          "session_not_ready",
          "Axis session is not ready; the page fell back to login/connect instead of showing Portfolio history.",
        );
      }

      throw createTaggedError("history_tab_missing", "History tab was not visible on the Portfolio page.");
    }

    await clickLocator(historyTab, "Portfolio History tab", profileLabel);
    try {
      return {
        rateLimited: false,
        snapshot: await waitForHistorySnapshot(page, profileLabel, timeoutMs),
      };
    } catch (error) {
      if (getErrorCode(error) === "history_rate_limited") {
        return {
          rateLimited: true,
          snapshot: null,
        };
      }

      throw error;
    }
  };

  const outcome = await recoverHistoryRateLimit({
    attemptHistory,
    switchToPoints: async (retry) => {
      const pointsTab = await waitForVisibleLocator(getPointsTabLocators(page), timeoutMs);
      if (!pointsTab) {
        throw createTaggedError(
          "history_tab_missing",
          `Points tab was not visible while recovering History 429 (retry ${retry}/${HISTORY_RATE_LIMIT_RETRY_COUNT}).`,
        );
      }

      await clickLocator(pointsTab, "Portfolio Points tab for History 429 recovery", profileLabel, 0);
    },
    reloadPage: () => reloadPage(page, profileLabel, "History still returned 429 after 5 Points/History retries"),
    wait: delay,
    onRetry: ({ retry, retryCount, waitMs }) => {
      profileLog(
        profileLabel,
        `History returned 429; switched to Points, waiting ${waitMs}ms before History retry ${retry}/${retryCount}`,
      );
    },
  });

  if (outcome.rateLimited || !outcome.snapshot) {
    throw createTaggedError(
      "history_rate_limited",
      "Axis History still returned status code 429 after 5 Points/History retries and one page reload.",
    );
  }

  if (outcome.reloaded) {
    profileLog(profileLabel, "History recovered after the 429 fallback page reload");
  }

  return outcome.snapshot;
}

async function openHistoryTab(page, profileLabel, timeoutMs = HISTORY_READY_TIMEOUT_MS) {
  const attemptTimeoutMs = Math.min(timeoutMs, HISTORY_MISSING_ATTEMPT_TIMEOUT_MS);
  const recoverableCodes = new Set([
    "history_tab_missing",
    "history_table_missing",
    "session_not_ready",
  ]);

  const outcome = await recoverMissingHistory({
    attemptHistory: () => openHistoryTabWithRateLimitRecovery(page, profileLabel, attemptTimeoutMs),
    reloadPage: (reload, error) => reloadPage(
      page,
      profileLabel,
      `History unavailable (${getErrorCode(error)}), reload ${reload}/${HISTORY_MISSING_RELOAD_COUNT}`,
    ),
    isRecoverableError: (error) => recoverableCodes.has(getErrorCode(error)),
    onReload: ({ error, reload, reloadCount }) => {
      profileLog(
        profileLabel,
        `History unavailable (${getErrorCode(error)}); reloading before retry ${reload}/${reloadCount}`,
      );
    },
  });

  if (outcome.reloads > 0) {
    profileLog(profileLabel, `History recovered after ${outcome.reloads} page reload(s)`);
  }

  return outcome.value;
}

async function waitForHistoryPageChange(page, profileLabel, beforeSignature, timeoutMs = HISTORY_PAGE_CHANGE_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const snapshot = await waitForHistorySnapshot(page, profileLabel, 5_000).catch((error) => {
      const code = getErrorCode(error);
      if (code === "history_table_missing") {
        return null;
      }

      throw error;
    });

    if (snapshot && snapshot.signature !== beforeSignature) {
      return snapshot;
    }

    await delay(1_000);
  }

  return waitForHistorySnapshot(page, profileLabel, 5_000).catch(() => null);
}

async function getNextButtonState(page) {
  const locator = await findVisibleLocator(getHistoryNextButtonLocators(page));
  return {
    disabled: await isLocatorDisabled(locator),
    locator,
  };
}

async function navigateToHistoryPage(page, targetPageNumber, profileLabel, timeoutMs = HISTORY_READY_TIMEOUT_MS) {
  let snapshot = await openHistoryTab(page, profileLabel, timeoutMs);
  let currentPageNumber = 1;

  while (currentPageNumber < targetPageNumber) {
    const { locator, disabled } = await getNextButtonState(page);
    if (!locator || disabled) {
      throw createTaggedError(
        "pagination_broken",
        `Could not navigate back to history page ${targetPageNumber}; Next was unavailable on page ${currentPageNumber}.`,
      );
    }

    const beforeSignature = snapshot.signature;
    await clickLocator(locator, `History Next button to page ${currentPageNumber + 1}`, profileLabel);
    const nextSnapshot = await waitForHistoryPageChange(page, profileLabel, beforeSignature, timeoutMs);
    if (!nextSnapshot || nextSnapshot.signature === beforeSignature) {
      throw createTaggedError(
        "pagination_broken",
        `History pagination did not advance while returning to page ${targetPageNumber}.`,
      );
    }

    snapshot = nextSnapshot;
    currentPageNumber += 1;
  }

  return snapshot;
}

async function waitForModalToDisappear(page, locators, timeoutMs = MODAL_DISMISS_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const visibleLocator = await findVisibleLocator(locators);
    if (!visibleLocator) {
      return true;
    }

    await delay(300);
  }

  return false;
}

async function dismissTransactionCompleteModal(page, profileLabel) {
  const allDoneButton = await waitForEnabledLocator(getAllDoneButtonLocators(page), MODAL_DISMISS_TIMEOUT_MS);
  if (allDoneButton) {
    await clickLocator(allDoneButton, "Transaction complete All Done button", profileLabel);
    await waitForModalToDisappear(page, getTransactionCompleteLocators(page));
    return true;
  }

  const closeButton = await findVisibleLocator(getCloseModalLocators(page));
  if (closeButton) {
    await clickLocator(closeButton, "Transaction complete close button", profileLabel);
    await waitForModalToDisappear(page, getTransactionCompleteLocators(page));
    return true;
  }

  await page.keyboard.press("Escape").catch(() => {});
  await shortPause();
  return waitForModalToDisappear(page, getTransactionCompleteLocators(page));
}

async function dismissRetryableTransactionModal(page, profileLabel) {
  const approveModal = await findVisibleLocator(getApproveModalLocators(page));
  const retryTransactionButton = await findVisibleLocator(getRetryTransactionLocators(page));
  if (!approveModal && !retryTransactionButton) {
    return false;
  }

  const closeButton = await findVisibleLocator(getCloseModalLocators(page));
  if (!closeButton) {
    return false;
  }

  await clickLocator(closeButton, "transaction modal close button before deferred retry", profileLabel);
  await waitForModalToDisappear(page, getApproveModalLocators(page));
  return true;
}

async function readInsufficientGasMessage(page) {
  const locator = await findVisibleLocator(getInsufficientGasLocators(page));
  if (!locator) {
    return "";
  }

  const modal = locator.locator("xpath=ancestor::div[contains(@class,'fixed') or contains(@class,'absolute') or contains(@role,'dialog')][1]");
  const modalText = await readLocatorText(modal);
  if (modalText) {
    return modalText;
  }

  return readLocatorText(locator);
}

async function readTransactionErrorMessage(page, locator) {
  const modal = locator.locator("xpath=ancestor::div[contains(@class,'fixed') or contains(@class,'absolute') or contains(@role,'dialog')][1]");
  const modalText = await readLocatorText(modal);
  return modalText || await readLocatorText(locator);
}

async function waitForApprovalProcessingStart(page, taskInfo, profileLabel, timeoutMs = SIGN_LOADING_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const loadingLocator = await findVisibleLocator(getApprovalLoadingLocators(page));
    if (loadingLocator) {
      profileLog(profileLabel, `task ${taskInfo.taskId} approval entered Loading... state`);
      return "loading";
    }

    if (await findVisibleLocator(getInsufficientGasLocators(page))) {
      return "insufficient-gas";
    }

    if (await findVisibleLocator(getTransactionCompleteLocators(page))) {
      return "complete-modal";
    }

    if (await findVisibleLocator(getRetryTransactionLocators(page))) {
      return "transaction-error";
    }

    const currentTask = await readTaskRowState(page, taskInfo.taskId);
    if (currentTask?.signed) {
      return "row-signed";
    }

    if (currentTask?.retryVisible) {
      return "row-retry";
    }

    await delay(250);
  }

  profileLog(profileLabel, `task ${taskInfo.taskId} Loading... state was too brief to observe; continuing completion wait`);
  return "not-observed";
}

async function waitForTaskApprovalOutcome(page, taskInfo, profileLabel, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastTaskState = null;
  let sawPendingOnChainState = false;

  while (Date.now() < deadline) {
    const insufficientGasLocator = await findVisibleLocator(getInsufficientGasLocators(page));
    if (insufficientGasLocator) {
      return {
        gasMessage: await readInsufficientGasMessage(page),
        outcome: "insufficient-gas",
        task: lastTaskState,
      };
    }

    const completeModal = await findVisibleLocator(getTransactionCompleteLocators(page));
    if (completeModal) {
      return {
        outcome: "complete-modal",
        task: lastTaskState,
      };
    }

    const retryTransactionButton = await findVisibleLocator(getRetryTransactionLocators(page));
    if (retryTransactionButton) {
      return {
        errorMessage: await readTransactionErrorMessage(page, retryTransactionButton),
        outcome: "transaction-error",
        task: lastTaskState,
      };
    }

    const currentTask = await readTaskRowState(page, taskInfo.taskId);
    if (currentTask) {
      lastTaskState = currentTask;

      if (currentTask.signed) {
        return {
          outcome: "row-signed",
          task: currentTask,
        };
      }


      if (currentTask.retryVisible) {
        return {
          outcome: "row-retry",
          task: currentTask,
        };
      }

      if (currentTask.txHash || /signing/i.test(currentTask.actionText)) {
        if (!sawPendingOnChainState) {
          sawPendingOnChainState = true;
          profileLog(
            profileLabel,
            `task ${taskInfo.taskId} is pending on-page after Approve (action="${currentTask.actionText}", txHash=${currentTask.txHash ?? "none"})`,
          );
        }
      }
    }

    await delay(SIGN_POST_APPROVE_POLL_INTERVAL_MS);
  }

  return {
    outcome: "timeout",
    sawPendingOnChainState,
    task: lastTaskState,
  };
}

async function recoverTaskAfterReload(
  page,
  taskInfo,
  profileLabel,
  reason,
  targetUrl,
  timeoutMs = HISTORY_READY_TIMEOUT_MS,
) {
  let lastError = null;

  for (let recoveryAttempt = 1; recoveryAttempt <= MAX_HISTORY_RECOVERY_NAV_ATTEMPTS; recoveryAttempt += 1) {
    try {
      await delay(HISTORY_RECOVERY_WAIT_MS);
      await openPortfolioPage(
        page,
        targetUrl,
        profileLabel,
        `${reason} for task ${taskInfo.taskId} (recovery nav ${recoveryAttempt}/${MAX_HISTORY_RECOVERY_NAV_ATTEMPTS})`,
      );
      const snapshot = await navigateToHistoryPage(page, taskInfo.pageNumber, profileLabel, timeoutMs);
      const task = snapshot.rows.find((row) => row.taskId === taskInfo.taskId) ?? null;

      if (!task) {
        throw createTaggedError(
          "task_row_not_found_after_reload",
          `Task ${taskInfo.taskId} was not found after reloading the page and returning to history page ${taskInfo.pageNumber}.`,
        );
      }

      return {
        snapshot,
        task,
      };
    } catch (error) {
      lastError = error;
      const code = getErrorCode(error);
      if (
        recoveryAttempt < MAX_HISTORY_RECOVERY_NAV_ATTEMPTS
        && ["session_not_ready", "history_tab_missing", "history_table_missing", "portfolio_open_failed"].includes(code)
      ) {
        profileLog(
          profileLabel,
          `recovery navigation ${recoveryAttempt}/${MAX_HISTORY_RECOVERY_NAV_ATTEMPTS} for task ${taskInfo.taskId} failed with ${code}; retrying`,
        );
        continue;
      }

      throw error;
    }
  }

  throw lastError ?? createTaggedError("unexpected_error", `Unknown recovery error for task ${taskInfo.taskId}.`);
}

async function runSingleTaskAttempt(
  page,
  taskInfo,
  profileLabel,
  targetUrl,
  timeoutMs = HISTORY_READY_TIMEOUT_MS,
) {
  const currentTask = await readTaskRowState(page, taskInfo.taskId);
  if (!currentTask) {
    throw createTaggedError(
      "sign_button_missing",
      `Task ${taskInfo.taskId} is no longer visible on history page ${taskInfo.pageNumber}.`,
    );
  }

  if (currentTask.signed) {
    return {
      signed: true,
      txHash: currentTask.txHash,
    };
  }

  if (/signing/i.test(currentTask.actionText)) {
    throw createTaggedError(
      "signed_state_not_updated",
      `Task ${taskInfo.taskId} is still showing Signing... and needs a reload verification before continuing.`,
    );
  }

  if (!currentTask.actionVisible || !currentTask.actionButton) {
    throw createTaggedError(
      "sign_button_missing",
      `Task ${taskInfo.taskId} no longer shows a Sign or Retry button on history page ${taskInfo.pageNumber}.`,
    );
  }

  await clickLocator(
    currentTask.actionButton,
    `${currentTask.actionButtonText || "Sign"} button for task ${taskInfo.taskId}`,
    profileLabel,
  );

  const approveModal = await waitForVisibleLocator(getApproveModalLocators(page), SIGN_APPROVE_WAIT_MS);
  if (!approveModal) {
    const postSignTaskState = await readTaskRowState(page, taskInfo.taskId);
    if (postSignTaskState?.signed) {
      return {
        signed: true,
        txHash: postSignTaskState.txHash ?? currentTask.txHash,
      };
    }

    if (postSignTaskState && (postSignTaskState.txHash || /signing/i.test(postSignTaskState.actionText))) {
      throw createTaggedError(
        "signed_state_not_updated",
        `Approve modal was not detected for task ${taskInfo.taskId}, but the row changed to "${postSignTaskState.actionText}" with txHash ${postSignTaskState.txHash ?? "none"}.`,
      );
    }

    throw createTaggedError(
      "approve_modal_not_found",
      `Approve transaction modal did not appear within ${SIGN_APPROVE_WAIT_MS}ms for task ${taskInfo.taskId}.`,
    );
  }

  const approveButton = await waitForEnabledLocator(getApproveButtonLocators(page), SIGN_APPROVE_WAIT_MS);
  if (!approveButton) {
    throw createTaggedError(
      "approve_click_failed",
      `Approve button did not become enabled within ${SIGN_APPROVE_WAIT_MS}ms for task ${taskInfo.taskId}.`,
    );
  }

  try {
    await clickLocator(approveButton, `enabled Approve button for task ${taskInfo.taskId}`, profileLabel, 0);
    await waitForApprovalProcessingStart(page, taskInfo, profileLabel);
  } catch (error) {
    throw createTaggedError(
      "approve_click_failed",
      `Failed to click the Approve button for task ${taskInfo.taskId}: ${toErrorMessage(error)}`,
    );
  }

  const approvalOutcome = await waitForTaskApprovalOutcome(
    page,
    taskInfo,
    profileLabel,
    Math.max(timeoutMs, SIGN_COMPLETE_WAIT_MS),
  );

  if (approvalOutcome.outcome === "timeout") {
    if (approvalOutcome.sawPendingOnChainState) {
      throw createTaggedError(
        "signed_state_not_updated",
        `Task ${taskInfo.taskId} showed on-page signing activity after Approve but never changed to Signed within ${timeoutMs}ms.`,
      );
    }

    throw createTaggedError(
      "complete_modal_not_found",
      `Transaction complete modal did not appear and task ${taskInfo.taskId} did not change to Signed after approving.`,
    );
  }

  if (approvalOutcome.outcome === "insufficient-gas") {
    const gasMessage = normalizeWhitespace(approvalOutcome.gasMessage);
    throw createTaggedError(
      "insufficient_gas",
      gasMessage
        ? `Profile wallet has insufficient gas to sign task ${taskInfo.taskId}. ${gasMessage}`
        : `Profile wallet has insufficient gas to sign task ${taskInfo.taskId}.`,
    );
  }

  if (approvalOutcome.outcome === "transaction-error" || approvalOutcome.outcome === "row-retry") {
    const transactionErrorMessage = normalizeWhitespace(approvalOutcome.errorMessage);
    throw createTaggedError(
      "transaction_retry_required",
      transactionErrorMessage
        ? `Task ${taskInfo.taskId} transaction failed and will be deferred for Retry. ${transactionErrorMessage}`
        : `Task ${taskInfo.taskId} changed to Retry and will be deferred while other tasks are processed.`,
    );
  }

  if (approvalOutcome.outcome === "row-signed") {
    return {
      signed: true,
      txHash: approvalOutcome.task?.txHash ?? currentTask.txHash,
    };
  }

  const dismissed = await dismissTransactionCompleteModal(page, profileLabel);
  if (!dismissed) {
    throw createTaggedError(
      "all_done_click_failed",
      `Could not dismiss the Transaction complete modal for task ${taskInfo.taskId}.`,
    );
  }

  const currentPageTask = await readTaskRowState(page, taskInfo.taskId);
  if (currentPageTask?.signed) {
    return {
      signed: true,
      txHash: currentPageTask.txHash,
    };
  }

  const recovery = await recoverTaskAfterReload(
    page,
    taskInfo,
    profileLabel,
    "signed state not updated",
    targetUrl,
    timeoutMs,
  );
  if (recovery.task.signed) {
    return {
      signed: true,
      txHash: recovery.task.txHash,
    };
  }

  throw createTaggedError(
    "signed_state_not_updated",
    `Task ${taskInfo.taskId} completed the approval flow but its row did not change to Signed.`,
  );
}

function createTaskState(taskInfo) {
  return {
    lastFailure: null,
    retryAfterOtherTasks: taskInfo.retryVisible ? RETRY_AFTER_OTHER_TASKS : 0,
    taskInfo,
    result: {
      action: taskInfo.signed ? "already-signed" : "failed",
      attempts: 0,
      errorCode: null,
      errorMessage: null,
      pageNumber: taskInfo.pageNumber,
      taskId: taskInfo.taskId,
      taskName: taskInfo.taskName,
      txHash: taskInfo.txHash ?? null,
    },
  };
}

function markTaskSigned(taskState, txHash = null) {
  taskState.result.action = "signed";
  taskState.result.errorCode = null;
  taskState.result.errorMessage = null;
  taskState.result.txHash = txHash ?? taskState.result.txHash;
}

function markTaskFailed(taskState) {
  const { taskInfo, result, lastFailure } = taskState;
  result.action = "failed";
  result.errorCode = "task_retry_exhausted";
  result.errorMessage = lastFailure
    ? `Task ${taskInfo.taskId} did not reach Signed after ${MAX_SIGN_ATTEMPTS} attempts. Last cause: ${lastFailure.code} - ${lastFailure.message}`
    : `Task ${taskInfo.taskId} did not reach Signed after ${MAX_SIGN_ATTEMPTS} attempts.`;
}

function setFatalTaskFailure(taskState, code, message) {
  taskState.result.action = "failed";
  taskState.result.errorCode = code;
  taskState.result.errorMessage = message;
}

function isFatalTaskError(code) {
  return PROFILE_ERROR_CODES.has(code) || PROFILE_ABORT_TASK_ERROR_CODES.has(code);
}

async function prepareTaskForDeferredRetry(
  page,
  taskState,
  profileLabel,
  targetUrl,
  timeoutMs,
) {
  const { taskInfo } = taskState;
  await dismissRetryableTransactionModal(page, profileLabel).catch(() => false);

  const currentTask = await readTaskRowState(page, taskInfo.taskId);
  if (currentTask?.signed) {
    return currentTask;
  }

  if (currentTask?.actionVisible) {
    return currentTask;
  }

  const recovery = await recoverTaskAfterReload(
    page,
    taskInfo,
    profileLabel,
    `prepare deferred retry after attempt ${taskState.result.attempts}`,
    targetUrl,
    timeoutMs,
  );
  return recovery.task;
}

async function processTaskAttempt(
  page,
  taskState,
  profileLabel,
  targetUrl,
  timeoutMs = HISTORY_READY_TIMEOUT_MS,
) {
  const { result, taskInfo } = taskState;

  if (taskInfo.signed) {
    return true;
  }

  result.attempts += 1;

  try {
    const attemptResult = await runSingleTaskAttempt(page, taskInfo, profileLabel, targetUrl, timeoutMs);
    markTaskSigned(taskState, attemptResult.txHash);
    return true;
  } catch (error) {
    const code = getErrorCode(error);
    const message = toErrorMessage(error);
    taskState.lastFailure = {
      code,
      message,
    };

    profileLog(
      profileLabel,
      `task ${taskInfo.taskId} attempt ${result.attempts}/${MAX_SIGN_ATTEMPTS} failed: ${code} - ${message}`,
    );

    if (isFatalTaskError(code)) {
      setFatalTaskFailure(taskState, code, message);
      throw attachTaskResultToError(error, result);
    }

    try {
      const retryTask = await prepareTaskForDeferredRetry(
        page,
        taskState,
        profileLabel,
        targetUrl,
        timeoutMs,
      );
      result.txHash = retryTask?.txHash ?? result.txHash;
      if (retryTask?.signed) {
        markTaskSigned(taskState, retryTask.txHash);
        return true;
      }
    } catch (recoveryError) {
      const recoveryCode = getErrorCode(recoveryError);
      const recoveryMessage = toErrorMessage(recoveryError);
      taskState.lastFailure = {
        code: recoveryCode,
        message: recoveryMessage,
      };

      if (isFatalTaskError(recoveryCode)) {
        setFatalTaskFailure(taskState, recoveryCode, recoveryMessage);
        throw attachTaskResultToError(recoveryError, result);
      }

      profileLog(
        profileLabel,
        `task ${taskInfo.taskId} deferred-retry preparation failed: ${recoveryCode} - ${recoveryMessage}`,
      );
    }
  }

  if (result.attempts >= MAX_SIGN_ATTEMPTS) {
    markTaskFailed(taskState);
    return true;
  }

  result.action = "retry-pending";
  result.errorCode = taskState.lastFailure?.code ?? null;
  result.errorMessage = taskState.lastFailure?.message ?? null;
  return false;
}

async function processHistoryPageTasks(
  page,
  taskRows,
  profileLabel,
  targetUrl,
  timeoutMs,
  onTaskResult,
) {
  const signQueue = [];
  const retryQueue = [];
  const recordedTaskIds = new Set();

  const recordTaskResult = async (taskState) => {
    if (recordedTaskIds.has(taskState.taskInfo.taskId)) {
      return;
    }

    recordedTaskIds.add(taskState.taskInfo.taskId);
    await onTaskResult(taskState.result);
  };

  for (const taskInfo of taskRows) {
    const taskState = createTaskState(taskInfo);
    if (taskInfo.signed) {
      await recordTaskResult(taskState);
    } else if (taskInfo.retryVisible) {
      retryQueue.push(taskState);
    } else {
      signQueue.push(taskState);
    }
  }

  while (signQueue.length > 0 || retryQueue.length > 0) {
    const eligibleRetryIndex = retryQueue.findIndex((taskState) => taskState.retryAfterOtherTasks <= 0);
    let taskState;

    if (eligibleRetryIndex >= 0) {
      [taskState] = retryQueue.splice(eligibleRetryIndex, 1);
      profileLog(profileLabel, `returning to Retry task ${taskState.taskInfo.taskId} after 3 other task attempts`);
    } else if (signQueue.length > 0) {
      taskState = signQueue.shift();
    } else {
      profileLog(
        profileLabel,
        `no Sign tasks remain on this page; waiting ${RETRY_IDLE_WAIT_MS}ms before the next Retry task`,
      );
      await delay(RETRY_IDLE_WAIT_MS);
      taskState = retryQueue.shift();
    }

    let completed;
    try {
      completed = await processTaskAttempt(page, taskState, profileLabel, targetUrl, timeoutMs);
    } catch (error) {
      await recordTaskResult(taskState);
      throw error;
    }

    for (const deferredTask of retryQueue) {
      deferredTask.retryAfterOtherTasks = Math.max(0, deferredTask.retryAfterOtherTasks - 1);
    }

    if (completed) {
      await recordTaskResult(taskState);
      continue;
    }

    taskState.retryAfterOtherTasks = RETRY_AFTER_OTHER_TASKS;
    retryQueue.push(taskState);
    profileLog(
      profileLabel,
      `deferred Retry task ${taskState.taskInfo.taskId}; will process 3 other tasks first or wait ${RETRY_IDLE_WAIT_MS}ms when no Sign tasks remain`,
    );
  }
}

async function processProfile(profile, options, workerIndex = 0, workerCount = 1) {
  const result = {
    errorCode: null,
    errorMessage: null,
    index: profile.index,
    pagesVisited: 0,
    profileId: profile.id,
    profileName: profile.name,
    status: "success",
    tasks: [],
  };

  let browser;
  let context;
  let page;

  try {
    log(`[profile ${profile.index}] starting ${profile.name} (${profile.id})`);

    if (options.concurrency > 1) {
      const { startDelayMs, slotStartMs, slotEndMs } = computeStaggeredStartDelay(workerIndex, workerCount);
      log(
        `[profile ${profile.index}] worker=${workerIndex + 1}/${workerCount}, concurrency=${options.concurrency}, slot=${slotStartMs}-${slotEndMs}ms, waiting ${startDelayMs}ms before opening profile`,
      );
      await delay(startDelayMs);
    }

    let startData;
    try {
      startData = await startProfile(options.apiBase, profile.id);
    } catch (error) {
      throw createTaggedError("gpm_start_failed", `Failed to start profile ${profile.id}: ${toErrorMessage(error)}`);
    }

    const endpoint = normalizeRemoteDebuggingAddress(startData.remote_debugging_address);
    log(`[profile ${profile.index}] attached endpoint ${endpoint}`);

    try {
      browser = await connectToBrowser(endpoint);
    } catch (error) {
      throw createTaggedError("cdp_attach_failed", `Failed to attach Playwright to profile ${profile.id}: ${toErrorMessage(error)}`);
    }

    ({ context, page } = await getOrCreatePage(browser, options.targetUrl));
    const profileLabel = `profile ${profile.index}`;

    try {
      profileLog(profileLabel, "opening and unlocking OKX before Axis");
      await prepareOkxWalletBeforeAxis(context, options, profileLabel);
    } catch (error) {
      throw createTaggedError(
        "okx_prepare_failed",
        `Failed to open/unlock OKX before Axis: ${toErrorMessage(error)}`,
      );
    }

    await openPortfolioPage(page, options.targetUrl, profileLabel, "initial portfolio open");

    let pageNumber = 1;
    let snapshot = await openHistoryTab(page, profileLabel, options.timeoutMs);
    const seenPageSignatures = new Set();

    while (true) {
      if (seenPageSignatures.has(snapshot.signature)) {
        throw createTaggedError(
          "pagination_broken",
          `History page ${pageNumber} repeated the same signature and pagination did not advance cleanly.`,
        );
      }

      seenPageSignatures.add(snapshot.signature);
      result.pagesVisited += 1;

      const taskRows = snapshot.rows.map((row) => ({
        ...row,
        pageNumber,
      }));

      await processHistoryPageTasks(
        page,
        taskRows,
        profileLabel,
        options.targetUrl,
        options.timeoutMs,
        async (taskResult) => {
          result.tasks.push(taskResult);
        },
      );

      const nextButtonState = await getNextButtonState(page);
      if (!nextButtonState.locator || nextButtonState.disabled) {
        break;
      }

      const beforeSignature = (await waitForHistorySnapshot(page, profileLabel, 5_000)).signature;
      await clickLocator(nextButtonState.locator, `History Next button from page ${pageNumber}`, profileLabel);
      const nextSnapshot = await waitForHistoryPageChange(page, profileLabel, beforeSignature, options.timeoutMs);
      if (!nextSnapshot || nextSnapshot.signature === beforeSignature) {
        throw createTaggedError(
          "pagination_broken",
          `History pagination did not advance after clicking Next on page ${pageNumber}.`,
        );
      }

      snapshot = nextSnapshot;
      pageNumber += 1;
    }

    const failedTaskCount = result.tasks.filter((task) => task.action === "failed").length;
    if (failedTaskCount > 0) {
      result.status = "partial";
      result.errorCode = "task_retry_exhausted";
      result.errorMessage = `${failedTaskCount} task(s) failed after ${MAX_SIGN_ATTEMPTS} attempts.`;
    }
  } catch (error) {
    const code = getErrorCode(error);
    result.status = result.tasks.length > 0 ? "partial" : "error";
    result.errorCode = code;
    result.errorMessage = toErrorMessage(error);
    log(`[profile ${profile.index}] error: ${code} - ${result.errorMessage}`);
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        log(`[profile ${profile.index}] browser close warning: ${toErrorMessage(error)}`);
      }
    }

    if (!options.keepOpen) {
      try {
        log(`[profile ${profile.index}] closing profile`);
        await closeProfile(options.apiBase, profile.id);
      } catch (error) {
        const closeError = toErrorMessage(error);
        log(`[profile ${profile.index}] close warning: ${closeError}`);
        result.closeWarning = closeError;
      }
    }
  }

  return result;
}

async function runProfiles(profiles, options, onResult) {
  const results = new Array(profiles.length);
  let nextCursor = 0;
  const workerCount = Math.min(options.concurrency, profiles.length);

  async function worker(workerIndex) {
    while (true) {
      const currentIndex = nextCursor;
      nextCursor += 1;

      if (currentIndex >= profiles.length) {
        return;
      }

      const result = await processProfile(profiles[currentIndex], options, workerIndex, workerCount);
      results[currentIndex] = result;
      await onResult(results.filter(Boolean));
    }
  }

  await Promise.all(Array.from({ length: workerCount }, (_, workerIndex) => worker(workerIndex)));
  return results;
}

async function main() {
  const argv = process.argv.slice(2);
  let envConfig = {
    keys: [],
    loaded: false,
    path: "",
  };
  if (!argv.includes("--help") && !argv.includes("-h") && !argv.includes("--skip-env-file")) {
    envConfig = await loadEnvConfig({
      argv,
      defaultFileName: "axis-cookies.env",
    });
  }

  const parsedOptions = parseArgs(argv);
  const resolvedGpmApi = await resolveGpmApiBase({
    configuredApiBase: parsedOptions.apiBase,
    isExplicit: parsedOptions.hasExplicitApiBase,
  });
  parsedOptions.apiBase = resolvedGpmApi.apiBase;
  if (resolvedGpmApi.source === "gpm_port_file") {
    process.stdout.write(`[gpm] Tu dong nhan API ${parsedOptions.apiBase} tu ${resolvedGpmApi.portFilePath}\n`);
  }
  await assertGpmApiReady(parsedOptions.apiBase, parsedOptions.sort);
  const options = await promptForMissingOptions(parsedOptions);
  const runTimestamp = formatRunTimestamp();
  const runOutputPaths = buildRunOutputPaths(options.output, options.errorOutput, runTimestamp);
  const { runDirPath, outputPath, errorOutputPath, insufficientGasTxtOutputPath } = runOutputPaths;
  const logFilePath = join(runDirPath, "axis-sign-tasks.log");

  options.output = outputPath;
  options.errorOutput = errorOutputPath;

  await mkdir(runDirPath, { recursive: true });
  configureLogFile(logFilePath);
  configureAxisLoginLogger(log);

  log(
    options.retryErrorsFrom
      ? `[init] retrying partial/error profiles from ${resolveOutputPath(options.retryErrorsFrom)} with concurrency ${options.concurrency}`
      : `[init] loading profiles ${options.startIndex}-${options.startIndex + options.limit - 1} from ${options.apiBase} with concurrency ${options.concurrency}`,
  );
  log(`[init] run timestamp ${runTimestamp}`);
  log(`[init] output folder: ${runDirPath}`);
  log(`[init] output JSON: ${resolveOutputPath(options.output)}`);
  log(`[init] output errors JSON: ${resolveOutputPath(errorOutputPath)}`);
  log(`[init] output insufficient gas TXT: ${resolveOutputPath(insufficientGasTxtOutputPath)}`);
  log(`[init] output log: ${resolveOutputPath(logFilePath)}`);
  log(envConfig.loaded
    ? `[init] loaded ENV config: ${envConfig.path} (${envConfig.keys.length} keys)`
    : `[init] ENV config not loaded, using inherited environment/CLI/defaults: ${envConfig.path || "axis-cookies.env"}`
  );
  log(`[init] OKX extension ID: ${options.okxExtensionId}`);

  const profiles = await selectProfiles(options);
  if (profiles.length === 0) {
    throw new Error("No profiles returned by GPM");
  }

  log(`[init] collected ${profiles.length} profiles`);

  let persistQueue = Promise.resolve();
  const results = await runProfiles(profiles, options, async (partialResults) => {
    persistQueue = persistQueue.then(async () => {
      await persistResults(options.output, partialResults);
      await persistErrorResults(errorOutputPath, partialResults);
      await persistInsufficientGasTxt(insufficientGasTxtOutputPath, partialResults);
    });
    await persistQueue;
  });

  log(`[done] wrote ${results.length} results to ${resolveOutputPath(options.output)}`);
  log(`[done] wrote ${results.filter((result) => result.status !== "success").length} partial/error profiles to ${resolveOutputPath(errorOutputPath)}`);
  log(
    `[done] wrote ${results.filter((result) => getInsufficientGasTask(result) || result.errorCode === "insufficient_gas").length} insufficient-gas profiles to ${resolveOutputPath(insufficientGasTxtOutputPath)}`,
  );
  await flushLogs();
}

main().catch(async (error) => {
  log(`Fatal: ${toErrorMessage(error)}`);
  await flushLogs().catch(() => {});
  process.exitCode = 1;
});
