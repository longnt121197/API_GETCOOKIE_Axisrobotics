import { chromium } from "playwright-core";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

const REQUIRED_COOKIE_NAMES = [
  "privy-session",
  "axis_session",
  "privy-token",
];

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

async function delay(ms) {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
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
  const rawContent = await readFile(resolve(retryErrorsFromPath), "utf8");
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

async function waitForCookies(context, targetUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastSeenNames = [];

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
      return {
        cookies: REQUIRED_COOKIE_NAMES.map((name) => cookiesByName.get(name)),
        cookieHeader: buildCookieHeader(cookiesByName),
      };
    }

    await delay(DEFAULTS.pollIntervalMs);
  }

  const missingSummary = REQUIRED_COOKIE_NAMES.filter((name) => !lastSeenNames.includes(name)).join(", ");
  throw new Error(`Missing required cookies after timeout: ${missingSummary || "unknown"}`);
}

async function persistResults(outputPath, results) {
  const resolvedOutputPath = resolve(outputPath);
  await mkdir(dirname(resolvedOutputPath), { recursive: true });
  await writeFile(resolvedOutputPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
}

function resolveErrorOutputPath(jsonOutputPath, explicitErrorOutputPath) {
  if (explicitErrorOutputPath) {
    return resolve(explicitErrorOutputPath);
  }

  const resolvedJsonPath = resolve(jsonOutputPath);
  if (resolvedJsonPath.toLowerCase().endsWith(".json")) {
    return resolvedJsonPath.slice(0, -5) + ".errors.json";
  }

  return `${resolvedJsonPath}.errors.json`;
}

function resolveTxtOutputPath(jsonOutputPath, explicitTxtOutputPath) {
  if (explicitTxtOutputPath) {
    return resolve(explicitTxtOutputPath);
  }

  const resolvedJsonPath = resolve(jsonOutputPath);
  if (resolvedJsonPath.toLowerCase().endsWith(".json")) {
    return resolvedJsonPath.slice(0, -5) + ".txt";
  }

  return `${resolvedJsonPath}.txt`;
}

async function persistCookieLines(txtOutputPath, results) {
  const resolvedTxtOutputPath = resolve(txtOutputPath);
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
  const resolvedErrorOutputPath = resolve(errorOutputPath);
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

    const keepOpenAnswer = await rl.question(`Keep profiles open? (y/N) [${options.keepOpen ? "y" : "N"}]: `);
    const normalizedKeepOpen = keepOpenAnswer.trim().toLowerCase();
    const keepOpen = normalizedKeepOpen
      ? ["y", "yes"].includes(normalizedKeepOpen)
      : options.keepOpen;

    return {
      ...options,
      endIndex,
      hasExplicitRange: true,
      concurrency,
      keepOpen,
      limit: endIndex - startIndex + 1,
      output,
      startIndex,
      txtOutput,
    };
  } finally {
    rl.close();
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

    log(`[profile ${profile.index}] waiting for cookies`);
    const { cookies, cookieHeader } = await waitForCookies(context, options.targetUrl, options.timeoutMs);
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
      ? `[init] retrying failed profiles from ${resolve(options.retryErrorsFrom)} with concurrency ${options.concurrency}`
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

  log(`[done] wrote ${results.length} results to ${resolve(options.output)}`);
  log(`[done] wrote ${results.filter((result) => result.status === "success").length} cookie lines to ${txtOutputPath}`);
  log(`[done] wrote ${results.filter((result) => result.status === "error").length} failed profiles to ${errorOutputPath}`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Fatal: ${message}\n`);
  process.exitCode = 1;
});
