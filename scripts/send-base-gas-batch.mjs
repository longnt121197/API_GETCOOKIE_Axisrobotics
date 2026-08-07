import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { readSheet } from "read-excel-file/node";
import {
  assertGpmApiReady,
  closeProfile,
  configureLogger,
  connectToBrowser,
  DEFAULT_OKX_EXTENSION_ID,
  delay,
  ensureOkxUnlocked,
  listProfiles,
  normalizeOkxExtensionId,
  normalizeRemoteDebuggingAddress,
  startProfile,
} from "./axis-login.mjs";
import { loadEnvConfig } from "./env-config.mjs";

const ETH_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/u;
const ETH_AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/u;
const TX_HASH_PATTERN = /0x[a-fA-F0-9]{64}/u;
const FINAL_STATUSES = new Set([
  "success",
  "submitted",
  "final_confirmation_armed",
  "unknown_after_confirm",
]);

const DEFAULTS = {
  amountEth: "0.00007",
  apiBase: "http://127.0.0.1:19995",
  chainCode: "20800",
  excelPath: "walletAddress.xlsx",
  groupSize: 10,
  output: "axis-gas-results.json",
  sort: 2,
  sourceEnd: 191,
  sourceStart: 11,
  sourceStep: 10,
  timeoutMs: 60_000,
};

const LOG_STATE = {
  filePath: "",
  pendingWrite: Promise.resolve(),
};

class PostConfirmError extends Error {
  constructor(message) {
    super(message);
    this.name = "PostConfirmError";
  }
}

function getAppBaseDir() {
  const execDir = dirname(process.execPath);
  const entryDir = process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd();
  return process.argv0 && process.argv0.toLowerCase().includes("node")
    ? process.cwd()
    : execDir || entryDir;
}

function resolvePath(filePath) {
  return isAbsolute(filePath) ? filePath : join(getAppBaseDir(), filePath);
}

function hasEnvValue(name) {
  return process.env[name] !== undefined && process.env[name] !== "";
}

function getEnvString(name, defaultValue) {
  return hasEnvValue(name) ? process.env[name] : defaultValue;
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

function requiredValue(value, flagName) {
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return value;
}

function parseInteger(value, flagName, { allowZero = false } = {}) {
  const parsed = Number.parseInt(requiredValue(value, flagName), 10);
  if (!Number.isInteger(parsed) || (allowZero ? parsed < 0 : parsed <= 0)) {
    throw new Error(`${flagName} must be ${allowZero ? "a non-negative" : "a positive"} integer`);
  }
  return parsed;
}

function getEnvInteger(name, defaultValue, options) {
  return hasEnvValue(name) ? parseInteger(process.env[name], name, options) : defaultValue;
}

function parseEthAmountToWei(value, label = "ETH amount") {
  const text = String(value ?? "").trim();
  if (!ETH_AMOUNT_PATTERN.test(text)) {
    throw new Error(`${label} must be a positive decimal with at most 18 decimal places`);
  }

  const [wholePart, fractionalPart = ""] = text.split(".");
  const wei = BigInt(wholePart) * 10n ** 18n
    + BigInt((fractionalPart + "0".repeat(18)).slice(0, 18));
  if (wei <= 0n) {
    throw new Error(`${label} must be greater than 0`);
  }
  return wei;
}

function canonicalEthAmount(value) {
  const text = String(value).trim();
  parseEthAmountToWei(text);
  if (!text.includes(".")) {
    return text;
  }
  return text.replace(/0+$/u, "").replace(/\.$/u, "");
}

function formatWeiAsEth(wei) {
  const whole = wei / 10n ** 18n;
  const fraction = String(wei % 10n ** 18n).padStart(18, "0").replace(/0+$/u, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function parseArgs(argv) {
  const options = {
    amountEth: canonicalEthAmount(getEnvString("AXIS_GAS_AMOUNT", DEFAULTS.amountEth)),
    apiBase: getEnvString("AXIS_API_BASE", DEFAULTS.apiBase).replace(/\/$/u, ""),
    chainCode: getEnvString("AXIS_GAS_CHAIN_CODE", DEFAULTS.chainCode),
    envFile: "",
    excelPath: getEnvString("AXIS_GAS_EXCEL", DEFAULTS.excelPath),
    execute: getEnvBoolean("AXIS_GAS_EXECUTE", false),
    groupSize: getEnvInteger("AXIS_GAS_GROUP_SIZE", DEFAULTS.groupSize),
    keepOpen: getEnvBoolean("AXIS_KEEP_OPEN", false),
    okxExtensionId: normalizeOkxExtensionId(
      getEnvString("OKX_EXTENSION_ID", DEFAULT_OKX_EXTENSION_ID),
    ),
    okxPassword: getEnvString("OKX_PASSWORD", ""),
    okxPasswordPrompt: null,
    output: getEnvString("AXIS_GAS_OUTPUT", DEFAULTS.output),
    resumeFrom: getEnvString("AXIS_GAS_RESUME_FROM", ""),
    sort: getEnvInteger("AXIS_SORT", DEFAULTS.sort, { allowZero: true }),
    sourceEnd: getEnvInteger("AXIS_GAS_SOURCE_END", DEFAULTS.sourceEnd),
    sourceIndex: getEnvInteger("AXIS_GAS_SOURCE_INDEX", 0, { allowZero: true }),
    sourceStart: getEnvInteger("AXIS_GAS_SOURCE_START", DEFAULTS.sourceStart),
    sourceStep: getEnvInteger("AXIS_GAS_SOURCE_STEP", DEFAULTS.sourceStep),
    targetLimit: getEnvInteger("AXIS_GAS_TARGET_LIMIT", 0, { allowZero: true }),
    targetProfile: getEnvInteger("AXIS_GAS_TARGET_PROFILE", 0, { allowZero: true }),
    timeoutMs: getEnvInteger("AXIS_GAS_TIMEOUT_MS", DEFAULTS.timeoutMs),
    yes: getEnvBoolean("AXIS_GAS_YES", false),
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--amount":
        options.amountEth = canonicalEthAmount(requiredValue(argv[++index], arg));
        break;
      case "--api-base":
        options.apiBase = requiredValue(argv[++index], arg).replace(/\/$/u, "");
        break;
      case "--chain-code":
        options.chainCode = requiredValue(argv[++index], arg);
        break;
      case "--dry-run":
        options.execute = false;
        break;
      case "--env-file":
        options.envFile = requiredValue(argv[++index], arg);
        break;
      case "--excel":
        options.excelPath = requiredValue(argv[++index], arg);
        break;
      case "--execute":
        options.execute = true;
        break;
      case "--group-size":
        options.groupSize = parseInteger(argv[++index], arg);
        break;
      case "--keep-open":
        options.keepOpen = true;
        break;
      case "--okx-extension-id":
        options.okxExtensionId = normalizeOkxExtensionId(requiredValue(argv[++index], arg), arg);
        break;
      case "--okx-password":
        options.okxPassword = requiredValue(argv[++index], arg);
        break;
      case "--output":
        options.output = requiredValue(argv[++index], arg);
        break;
      case "--resume-from":
        options.resumeFrom = requiredValue(argv[++index], arg);
        break;
      case "--sort":
        options.sort = parseInteger(argv[++index], arg, { allowZero: true });
        break;
      case "--source-end":
        options.sourceEnd = parseInteger(argv[++index], arg);
        break;
      case "--source-index":
        options.sourceIndex = parseInteger(argv[++index], arg);
        break;
      case "--source-start":
        options.sourceStart = parseInteger(argv[++index], arg);
        break;
      case "--source-step":
        options.sourceStep = parseInteger(argv[++index], arg);
        break;
      case "--target-limit":
        options.targetLimit = parseInteger(argv[++index], arg);
        break;
      case "--target-profile":
        options.targetProfile = parseInteger(argv[++index], arg);
        break;
      case "--timeout-ms":
        options.timeoutMs = parseInteger(argv[++index], arg);
        break;
      case "--yes":
        options.yes = true;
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

  if (options.sourceEnd < options.sourceStart) {
    throw new Error("--source-end must be greater than or equal to --source-start");
  }
  if (options.targetProfile && !options.sourceIndex) {
    throw new Error("--target-profile requires --source-index");
  }
  if (options.targetProfile && options.targetLimit) {
    throw new Error("Use either --target-profile or --target-limit, not both");
  }
  if (!/^\d+$/u.test(options.chainCode)) {
    throw new Error("--chain-code must contain digits only");
  }

  return options;
}

function printHelp() {
  process.stdout.write(`
Usage:
  node scripts/send-base-gas-batch.mjs [options]

Default mapping:
  GPM 11  -> Excel profiles 11..20
  GPM 21  -> Excel profiles 21..30
  ...
  GPM 191 -> Excel profiles 191..200

Safety:
  Dry-run is the default. No GPM profile is opened and no transaction is sent
  unless --execute is supplied. The final OKX screen must show Base, the exact
  recipient address, and the exact amount before the last Confirm is clicked.

Options:
  --excel <path>             Workbook path. Default: ${DEFAULTS.excelPath}
  --amount <ETH>             Fixed ETH per recipient. Default: ${DEFAULTS.amountEth}
  --execute                  Enable real OKX confirmations
  --dry-run                  Validate and print the plan only (default)
  --source-index <n>         Run only one GPM source profile index
  --target-profile <n>       Run only one Excel target; requires --source-index
  --target-limit <n>         Limit recipients per source group (for testing)
  --source-start <n>         First source profile. Default: ${DEFAULTS.sourceStart}
  --source-end <n>           Last source profile. Default: ${DEFAULTS.sourceEnd}
  --source-step <n>          Source profile step. Default: ${DEFAULTS.sourceStep}
  --group-size <n>           Recipients per source. Default: ${DEFAULTS.groupSize}
  --resume-from <path>       Skip submitted/manual-check records from an earlier result JSON
  --output <path>            Result JSON name. Default: ${DEFAULTS.output}
  --chain-code <n>           OKX internal Base send route. Default: ${DEFAULTS.chainCode}
  --sort <0|1|2|3>           GPM profile sort mode. Default: ${DEFAULTS.sort}
  --api-base <url>           GPM local API. Default: ${DEFAULTS.apiBase}
  --okx-extension-id <id>    OKX extension ID. Default: ${DEFAULT_OKX_EXTENSION_ID}
  --okx-password <text>      Prefer OKX_PASSWORD in axis-gas.env
  --timeout-ms <n>           UI wait after final Confirm. Default: ${DEFAULTS.timeoutMs}
  --keep-open                Keep GPM profiles open after processing
  --yes                      Skip the interactive SEND confirmation with --execute
  --env-file <path>          ENV file. Default: axis-gas.env
  --help, -h                 Show this help
`.trimStart());
}

function formatRunTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    pad(date.getDate()),
    pad(date.getMonth() + 1),
    date.getFullYear(),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("-");
}

function buildRunPaths(outputPath, timestamp) {
  const resolvedOutput = resolvePath(outputPath);
  const info = parse(resolvedOutput);
  const runDir = join(info.dir, `${info.name}-${timestamp}`);
  return {
    errorsPath: join(runDir, "axis-gas.errors.json"),
    logPath: join(runDir, "axis-gas.log"),
    manualCheckPath: join(runDir, "axis-gas.manual-check.json"),
    resultPath: join(runDir, info.base),
    runDir,
  };
}

function log(message) {
  const line = `${new Date().toISOString()} ${message}`;
  process.stderr.write(`${line}\n`);
  if (LOG_STATE.filePath) {
    LOG_STATE.pendingWrite = LOG_STATE.pendingWrite
      .then(() => appendFile(LOG_STATE.filePath, `${line}\n`, "utf8"))
      .catch((error) => {
        process.stderr.write(`[log] write warning: ${error.message}\n`);
      });
  }
}

async function configureRunLogger(filePath) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, "", "utf8");
  LOG_STATE.filePath = filePath;
  configureLogger(log);
}

async function flushLog() {
  await LOG_STATE.pendingWrite;
}

function buildSourceIndices(options) {
  if (options.sourceIndex) {
    return [options.sourceIndex];
  }

  const indices = [];
  for (let index = options.sourceStart; index <= options.sourceEnd; index += options.sourceStep) {
    indices.push(index);
  }
  return indices;
}

function parseProfileNumber(value) {
  const match = String(value ?? "").trim().match(/(\d+)$/u);
  return match ? Number.parseInt(match[1], 10) : 0;
}

function buildWalletMap(rows) {
  const walletMap = new Map();
  const duplicateProfileNumbers = [];

  rows.forEach((row, rowIndex) => {
    const profileNumber = parseProfileNumber(row?.[0]);
    const address = String(row?.[1] ?? "").trim();
    if (!profileNumber && !address) {
      return;
    }
    if (!profileNumber) {
      return;
    }
    if (walletMap.has(profileNumber)) {
      duplicateProfileNumbers.push(profileNumber);
      return;
    }
    walletMap.set(profileNumber, {
      address,
      excelProfile: String(row?.[0] ?? "").trim(),
      profileNumber,
      rowNumber: rowIndex + 1,
    });
  });

  if (duplicateProfileNumbers.length > 0) {
    throw new Error(`Excel contains duplicate profile numbers: ${duplicateProfileNumbers.join(", ")}`);
  }
  return walletMap;
}

function buildPlan(options, walletMap) {
  const sourceIndices = buildSourceIndices(options);
  const groups = sourceIndices.map((sourceIndex) => {
    let targetNumbers = Array.from(
      { length: options.groupSize },
      (_unused, offset) => sourceIndex + offset,
    );

    if (options.targetProfile) {
      if (!targetNumbers.includes(options.targetProfile)) {
        throw new Error(
          `Target profile ${options.targetProfile} is outside source ${sourceIndex}'s group ${sourceIndex}..${sourceIndex + options.groupSize - 1}`,
        );
      }
      targetNumbers = [options.targetProfile];
    } else if (options.targetLimit) {
      targetNumbers = targetNumbers.slice(0, options.targetLimit);
    }

    const targets = targetNumbers.map((profileNumber) => {
      const target = walletMap.get(profileNumber);
      if (!target) {
        throw new Error(`Excel is missing target profile ${profileNumber}`);
      }
      if (!ETH_ADDRESS_PATTERN.test(target.address)) {
        throw new Error(
          `Invalid EVM address for Excel profile ${profileNumber} at row ${target.rowNumber}: ${target.address || "blank"}`,
        );
      }
      return target;
    });

    return { sourceIndex, targets };
  });

  const addressOwners = new Map();
  for (const group of groups) {
    for (const target of group.targets) {
      const normalized = target.address.toLowerCase();
      const owners = addressOwners.get(normalized) ?? [];
      owners.push(target.profileNumber);
      addressOwners.set(normalized, owners);
    }
  }
  const duplicates = [...addressOwners.entries()].filter(([, owners]) => owners.length > 1);
  if (duplicates.length > 0) {
    const details = duplicates.map(([address, owners]) => `${address}: ${owners.join(",")}`).join("; ");
    throw new Error(`Selected Excel targets contain duplicate addresses: ${details}`);
  }

  return groups;
}

function transactionKey(sourceIndex, target, amountEth) {
  return [sourceIndex, target.profileNumber, target.address.toLowerCase(), amountEth].join(":");
}

async function loadResumeRecords(filePath) {
  if (!filePath) {
    return new Map();
  }
  const content = await readFile(resolvePath(filePath), "utf8");
  const parsed = JSON.parse(content);
  const records = Array.isArray(parsed) ? parsed : parsed?.results;
  if (!Array.isArray(records)) {
    throw new Error(`Resume file ${filePath} must contain a results array`);
  }

  const map = new Map();
  for (const record of records) {
    if (!record?.sourceIndex || !record?.targetProfileNumber || !record?.targetAddress || !record?.amountEth) {
      continue;
    }
    const key = [
      record.sourceIndex,
      record.targetProfileNumber,
      String(record.targetAddress).toLowerCase(),
      record.amountEth,
    ].join(":");
    map.set(key, record);
  }
  return map;
}

async function atomicWriteJson(filePath, value) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporaryPath, filePath);
}

async function persistRunState(paths, runState) {
  await atomicWriteJson(paths.resultPath, runState);
  const errors = runState.results.filter((result) => (
    result.status === "error_pre_confirm" || result.status === "profile_error"
  ));
  const manualChecks = runState.results.filter((result) => (
    result.status === "final_confirmation_armed" || result.status === "unknown_after_confirm"
  ));
  await atomicWriteJson(paths.errorsPath, errors);
  await atomicWriteJson(paths.manualCheckPath, manualChecks);
}

function getSendUrl(options) {
  return `chrome-extension://${options.okxExtensionId}/notification.html#/send/${options.chainCode}/edit`;
}

async function getCombinedBodyText(page) {
  const texts = [];
  for (const frame of page.frames()) {
    const text = await frame.locator("body").innerText({ timeout: 1_000 }).catch(() => "");
    if (text) {
      texts.push(text);
    }
  }
  return texts.join("\n");
}

function compactUiText(value) {
  return String(value ?? "").replace(/\s+/gu, "").toLowerCase();
}

async function findVisibleFromFactories(page, factories, { enabled = false } = {}) {
  for (const frame of page.frames()) {
    for (const factory of factories) {
      let locator;
      try {
        locator = factory(frame);
      } catch {
        continue;
      }
      const count = Math.min(await locator.count().catch(() => 0), 20);
      for (let index = 0; index < count; index += 1) {
        const candidate = locator.nth(index);
        if (!(await candidate.isVisible().catch(() => false))) {
          continue;
        }
        if (enabled && !(await candidate.isEnabled().catch(() => false))) {
          continue;
        }
        return candidate;
      }
    }
  }
  return null;
}

async function waitForVisibleFromFactories(page, factories, timeoutMs, label, options = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.isClosed()) {
      throw new Error(`OKX page closed while waiting for ${label}`);
    }
    const locator = await findVisibleFromFactories(page, factories, options);
    if (locator) {
      return locator;
    }
    await delay(300);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForBodyText(page, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastText = "";
  while (Date.now() < deadline) {
    if (page.isClosed()) {
      throw new Error(`OKX page closed while waiting for ${label}`);
    }
    lastText = await getCombinedBodyText(page);
    if (predicate(lastText)) {
      return lastText;
    }
    await delay(300);
  }
  throw new Error(`Timed out waiting for ${label}. Last page text: ${lastText.slice(0, 500)}`);
}

function buttonFactories(label) {
  return [
    (frame) => frame.getByRole("button", { exact: true, name: label }),
    (frame) => frame.locator(`button:has-text("${label}")`),
  ];
}

const RECIPIENT_FIELD_FACTORIES = [
  (frame) => frame.locator('input[placeholder*="address" i]'),
  (frame) => frame.locator('textarea[placeholder*="address" i]'),
  (frame) => frame.locator('input[data-testid*="address" i]'),
  (frame) => frame.locator('input:not([type="hidden"]):not([type="password"]):not([disabled])'),
  (frame) => frame.locator("textarea:not([disabled])"),
  (frame) => frame.locator('[contenteditable="true"]'),
];

const AMOUNT_FIELD_FACTORIES = [
  (frame) => frame.locator('input[inputmode="decimal"]'),
  (frame) => frame.locator('input[placeholder*="amount" i]'),
  (frame) => frame.locator('input[type="number"]'),
  (frame) => frame.locator('input:not([type="hidden"]):not([type="password"]):not([disabled])'),
  (frame) => frame.locator('[contenteditable="true"]'),
];

async function fillEditable(locator, value) {
  try {
    await locator.fill(value);
  } catch {
    await locator.click();
    await locator.press("Control+a");
    await locator.type(value, { delay: 30 });
  }

  const currentValue = await locator.inputValue().catch(async () => (
    await locator.textContent().catch(() => "")
  ));
  if (compactUiText(currentValue) !== compactUiText(value)) {
    throw new Error(`OKX field did not retain expected value ${value}`);
  }
}

async function clickButton(page, label, timeoutMs = 30_000) {
  const button = await waitForVisibleFromFactories(
    page,
    buttonFactories(label),
    timeoutMs,
    `${label} button`,
    { enabled: true },
  );
  await button.click();
  return button;
}

function validateConfirmSummaryText(bodyText, targetAddress, amountEth) {
  const compact = compactUiText(bodyText);
  const errors = [];
  if (!compact.includes("confirmsend")) {
    errors.push("Confirm Send title missing");
  }
  if (!compact.includes("networkbase")) {
    errors.push("Base network confirmation missing");
  }
  if (!compact.includes(targetAddress.toLowerCase())) {
    errors.push("recipient address does not match Excel");
  }
  if (!compact.includes(`${amountEth.toLowerCase()}eth`)) {
    errors.push("ETH amount does not match configured amount");
  }
  if (errors.length > 0) {
    throw new Error(`Final OKX summary validation failed: ${errors.join("; ")}`);
  }
}

async function captureDebugScreenshot(page, paths, label) {
  if (!page || page.isClosed()) {
    return "";
  }
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]+/gu, "-");
  const screenshotPath = join(paths.runDir, `${safeLabel}.png`);
  await page.screenshot({ fullPage: true, path: screenshotPath }).catch(() => {});
  return screenshotPath;
}

async function waitForSubmissionOutcome(page, previousUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastBodyText = "";
  while (Date.now() < deadline) {
    if (page.isClosed()) {
      return { detail: "OKX page closed after final Confirm", status: "submitted", transactionHash: "" };
    }

    lastBodyText = await getCombinedBodyText(page);
    const compact = compactUiText(lastBodyText);
    const transactionHash = lastBodyText.match(TX_HASH_PATTERN)?.[0] ?? "";
    if (/(transactionsent|submitted|sentsuccessfully|success|viewonexplorer)/iu.test(compact)) {
      return { detail: "OKX displayed a submission/success state", status: "submitted", transactionHash };
    }
    if (/(insufficient|failed|error|rejected|declined)/iu.test(compact)) {
      throw new PostConfirmError(`OKX showed an error after final Confirm: ${lastBodyText.slice(0, 500)}`);
    }

    const finalTitleVisible = compact.includes("confirmsend");
    const urlChanged = page.url() !== previousUrl;
    if (!finalTitleVisible && urlChanged) {
      await delay(2_000);
      const settledText = await getCombinedBodyText(page);
      const settledHash = settledText.match(TX_HASH_PATTERN)?.[0] ?? transactionHash;
      return {
        detail: "OKX left the Confirm Send route after final Confirm",
        status: "submitted",
        transactionHash: settledHash,
      };
    }
    await delay(500);
  }

  throw new PostConfirmError(
    `Could not prove the result within ${timeoutMs}ms after final Confirm. Last page text: ${lastBodyText.slice(0, 500)}`,
  );
}

async function sendSingleTransaction({
  amountEth,
  onFinalConfirmationArmed,
  options,
  page,
  paths,
  sourceIndex,
  target,
}) {
  const label = `source-${sourceIndex}-target-${target.profileNumber}`;
  const sendUrl = getSendUrl(options);
  log(`[${label}] opening OKX Base send route`);
  await page.goto(sendUrl, { timeout: 60_000, waitUntil: "domcontentloaded" });
  await waitForBodyText(
    page,
    (text) => /send\s*to/iu.test(text),
    30_000,
    "OKX Send to screen",
  );

  const recipientField = await waitForVisibleFromFactories(
    page,
    RECIPIENT_FIELD_FACTORIES,
    30_000,
    "recipient address field",
    { enabled: true },
  );
  await fillEditable(recipientField, target.address);
  log(`[${label}] recipient entered: ${target.address}`);
  await clickButton(page, "Next");

  await waitForBodyText(
    page,
    (text) => /\bsend\b/iu.test(text) && /confirm/iu.test(text),
    30_000,
    "OKX amount screen",
  );
  const amountField = await waitForVisibleFromFactories(
    page,
    AMOUNT_FIELD_FACTORIES,
    30_000,
    "ETH amount field",
    { enabled: true },
  );
  await fillEditable(amountField, amountEth);
  log(`[${label}] amount entered: ${amountEth} ETH`);
  await clickButton(page, "Confirm");

  const summaryText = await waitForBodyText(
    page,
    (text) => /confirm\s*send/iu.test(text),
    30_000,
    "OKX Confirm Send screen",
  );
  try {
    validateConfirmSummaryText(summaryText, target.address, amountEth);
  } catch (error) {
    await captureDebugScreenshot(page, paths, `${label}-summary-mismatch`);
    throw error;
  }
  log(`[${label}] final summary verified: Base / ${target.address} / ${amountEth} ETH`);

  const finalConfirmButton = await waitForVisibleFromFactories(
    page,
    buttonFactories("Confirm"),
    30_000,
    "final Confirm button",
    { enabled: true },
  );
  await onFinalConfirmationArmed(summaryText);

  const previousUrl = page.url();
  try {
    await finalConfirmButton.click();
  } catch (error) {
    if (!page.isClosed()) {
      throw new PostConfirmError(
        `Final Confirm click returned an error and transaction state is uncertain: ${error.message}`,
      );
    }
  }
  log(`[${label}] final Confirm clicked`);
  return waitForSubmissionOutcome(page, previousUrl, options.timeoutMs);
}

async function confirmExecution(options, transactionCount, totalEth) {
  if (!options.execute || options.yes) {
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Real execution requires an interactive terminal, or pass --yes with --execute");
  }

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(
      `\nREAL SEND: ${transactionCount} transactions, ${options.amountEth} ETH each, total ${totalEth} ETH plus network fees.\n`,
    );
    const answer = await readline.question('Type "SEND" to continue: ');
    if (answer.trim() !== "SEND") {
      throw new Error("Real send cancelled because SEND was not entered");
    }
  } finally {
    readline.close();
  }
}

async function processSourceGroup({ group, options, paths, profiles, resumeRecords, runState }) {
  const sourceIndex = group.sourceIndex;
  const profile = profiles[sourceIndex - 1];
  if (!profile) {
    throw new Error(`GPM sorted profile list does not contain source index ${sourceIndex}`);
  }

  let browser;
  let walletPage;
  let manualCheckRequired = false;
  try {
    log(`[source ${sourceIndex}] starting ${profile.name} (${profile.id})`);
    const startData = await startProfile(options.apiBase, profile.id);
    const endpoint = normalizeRemoteDebuggingAddress(startData.remote_debugging_address);
    browser = await connectToBrowser(endpoint);
    const context = browser.contexts()[0];
    if (!context) {
      throw new Error("No browser context available after CDP connection");
    }

    walletPage = await ensureOkxUnlocked(context, options, `source ${sourceIndex}`);
    for (const target of group.targets) {
      const key = transactionKey(sourceIndex, target, options.amountEth);
      const prior = resumeRecords.get(key);
      if (prior && FINAL_STATUSES.has(prior.status)) {
        const skipped = {
          amountEth: options.amountEth,
          priorStatus: prior.status,
          sourceIndex,
          sourceProfileId: profile.id,
          sourceProfileName: profile.name,
          status: "skipped_resume",
          targetAddress: target.address,
          targetExcelProfile: target.excelProfile,
          targetProfileNumber: target.profileNumber,
          timestamp: new Date().toISOString(),
        };
        runState.results.push(skipped);
        await persistRunState(paths, runState);
        log(`[source ${sourceIndex}] skipping target ${target.profileNumber}; prior status=${prior.status}`);
        continue;
      }

      const record = {
        amountEth: options.amountEth,
        sourceIndex,
        sourceProfileId: profile.id,
        sourceProfileName: profile.name,
        status: "preparing",
        targetAddress: target.address,
        targetExcelProfile: target.excelProfile,
        targetProfileNumber: target.profileNumber,
        timestamp: new Date().toISOString(),
      };
      runState.results.push(record);
      await persistRunState(paths, runState);

      try {
        const outcome = await sendSingleTransaction({
          amountEth: options.amountEth,
          onFinalConfirmationArmed: async (summaryText) => {
            record.finalConfirmationArmedAt = new Date().toISOString();
            record.status = "final_confirmation_armed";
            record.verifiedSummary = {
              amountEth: options.amountEth,
              network: "Base",
              targetAddress: target.address,
            };
            record.summaryTextPreview = summaryText.slice(0, 1_000);
            await persistRunState(paths, runState);
          },
          options,
          page: walletPage,
          paths,
          sourceIndex,
          target,
        });
        record.detail = outcome.detail;
        record.status = outcome.status;
        record.submittedAt = new Date().toISOString();
        record.transactionHash = outcome.transactionHash;
        await persistRunState(paths, runState);
      } catch (error) {
        record.error = error instanceof Error ? error.message : String(error);
        record.failedAt = new Date().toISOString();
        if (error instanceof PostConfirmError || record.status === "final_confirmation_armed") {
          record.status = "unknown_after_confirm";
          manualCheckRequired = true;
          record.screenshotPath = await captureDebugScreenshot(
            walletPage,
            paths,
            `source-${sourceIndex}-target-${target.profileNumber}-manual-check`,
          );
          await persistRunState(paths, runState);
          log(`[source ${sourceIndex}] stopping: manual transaction check required for target ${target.profileNumber}`);
          break;
        }
        record.status = "error_pre_confirm";
        record.screenshotPath = await captureDebugScreenshot(
          walletPage,
          paths,
          `source-${sourceIndex}-target-${target.profileNumber}-error`,
        );
        await persistRunState(paths, runState);
        log(`[source ${sourceIndex}] target ${target.profileNumber} failed before final Confirm: ${record.error}`);
      }
    }
  } catch (error) {
    runState.results.push({
      error: error instanceof Error ? error.message : String(error),
      sourceIndex,
      sourceProfileId: profile.id,
      sourceProfileName: profile.name,
      status: "profile_error",
      timestamp: new Date().toISOString(),
    });
    await persistRunState(paths, runState);
  } finally {
    if (browser && !manualCheckRequired && !options.keepOpen) {
      await browser.close().catch((error) => {
        log(`[source ${sourceIndex}] browser close warning: ${error.message}`);
      });
    }
    if (manualCheckRequired) {
      log(`[source ${sourceIndex}] profile kept open because final transaction status is uncertain`);
    } else if (options.keepOpen) {
      log(`[source ${sourceIndex}] profile kept open by --keep-open`);
    } else if (!options.keepOpen) {
      await closeProfile(options.apiBase, profile.id).catch((error) => {
        log(`[source ${sourceIndex}] profile close warning: ${error.message}`);
      });
    }
  }

  return { manualCheckRequired };
}

async function main() {
  const argv = process.argv.slice(2);
  const helpRequested = argv.includes("--help") || argv.includes("-h");
  let envLoad = { loaded: false, path: "" };
  if (!helpRequested) {
    envLoad = await loadEnvConfig({ argv, defaultFileName: "axis-gas.env" });
  }
  const options = parseArgs(argv);
  const paths = buildRunPaths(options.output, formatRunTimestamp());
  await mkdir(paths.runDir, { recursive: true });
  await configureRunLogger(paths.logPath);

  const excelPath = resolvePath(options.excelPath);
  const rows = await readSheet(excelPath);
  const walletMap = buildWalletMap(rows);
  const groups = buildPlan(options, walletMap);
  const plannedTransactionCount = groups.reduce((sum, group) => sum + group.targets.length, 0);
  const amountWei = parseEthAmountToWei(options.amountEth);
  const resumeRecords = await loadResumeRecords(options.resumeFrom);
  const resumeSkipCount = groups.reduce((sum, group) => (
    sum + group.targets.filter((target) => {
      const prior = resumeRecords.get(transactionKey(group.sourceIndex, target, options.amountEth));
      return prior && FINAL_STATUSES.has(prior.status);
    }).length
  ), 0);
  const transactionCount = plannedTransactionCount - resumeSkipCount;
  const totalEth = formatWeiAsEth(amountWei * BigInt(transactionCount));

  const runState = {
    meta: {
      amountEth: options.amountEth,
      chainCode: options.chainCode,
      createdAt: new Date().toISOString(),
      dryRun: !options.execute,
      envFile: envLoad.loaded ? envLoad.path : "",
      excelPath,
      groupCount: groups.length,
      network: "Base",
      okxExtensionId: options.okxExtensionId,
      plannedTransactionCount,
      resumeSkipCount,
      totalEthExcludingFees: totalEth,
      transactionCount,
    },
    plan: groups.map((group) => ({
      sourceIndex: group.sourceIndex,
      targets: group.targets.map((target) => ({
        address: target.address,
        excelProfile: target.excelProfile,
        profileNumber: target.profileNumber,
      })),
    })),
    results: [],
  };
  await persistRunState(paths, runState);

  log(`[init] mode=${options.execute ? "EXECUTE" : "DRY RUN"}`);
  log(`[init] ${groups.length} source groups; ${transactionCount} pending transactions; ${resumeSkipCount} skipped from resume`);
  log(`[init] ${options.amountEth} ETH each; ${totalEth} ETH total excluding fees`);
  log(`[init] Excel: ${excelPath}`);
  log(`[init] result: ${paths.resultPath}`);

  if (!options.execute) {
    process.stdout.write(
      `DRY RUN OK: ${groups.length} source profiles, ${transactionCount} recipients, ${options.amountEth} ETH each, ${totalEth} ETH total excluding fees.\nPlan: ${paths.resultPath}\n`,
    );
    await flushLog();
    return;
  }

  await confirmExecution(options, transactionCount, totalEth);
  await assertGpmApiReady(options.apiBase, options.sort);
  const maxSourceIndex = Math.max(...groups.map((group) => group.sourceIndex));
  const profiles = await listProfiles({
    apiBase: options.apiBase,
    limit: maxSourceIndex,
    sort: options.sort,
  });

  for (const group of groups) {
    const result = await processSourceGroup({
      group,
      options,
      paths,
      profiles,
      resumeRecords,
      runState,
    });
    if (result.manualCheckRequired) {
      log("[stop] batch stopped because a final Confirm result requires manual review");
      process.exitCode = 2;
      break;
    }
  }

  runState.meta.completedAt = new Date().toISOString();
  await persistRunState(paths, runState);
  await flushLog();
}

export {
  buildPlan,
  buildSourceIndices,
  buildWalletMap,
  canonicalEthAmount,
  compactUiText,
  formatWeiAsEth,
  parseEthAmountToWei,
  validateConfirmSummaryText,
};

if (process.env.AXIS_GAS_IMPORT_ONLY !== "1") {
  main().catch(async (error) => {
    process.stderr.write(`[axis-gas] Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    await flushLog().catch(() => {});
    process.exitCode = 1;
  });
}
