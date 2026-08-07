import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import readline from "node:readline";
import { loadEnvConfig } from "./env-config.mjs";

const DEFAULT_OKX_EXTENSION_ID = "oaonnfepgafchfeggefgljggcbeejddn";
const OKX_EXTENSION_ID_PATTERN = /^[a-p]{32}$/i;

const DEFAULTS = {
  apiBase: "http://127.0.0.1:19343",
  concurrency: 1,
  cookieOutput: "axis-cookies.json",
  cookieTimeoutMs: 180_000,
  endIndex: 200,
  limit: 200,
  signOutput: "axis-sign-tasks.json",
  signTimeoutMs: 45_000,
  startIndex: 1,
};

function hasEnvValue(name) {
  return process.env[name] !== undefined && process.env[name] !== "";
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

function getEnvString(name, defaultValue) {
  return hasEnvValue(name) ? process.env[name] : defaultValue;
}

function getEnvPositiveInteger(name, defaultValue) {
  return hasEnvValue(name) ? parsePositiveInteger(process.env[name], name) : defaultValue;
}

function getEnvBoolean(name, defaultValue) {
  if (!hasEnvValue(name)) {
    return defaultValue;
  }

  const normalizedValue = process.env[name].trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(normalizedValue)) {
    return true;
  }

  if (["0", "false", "no", "n", "off"].includes(normalizedValue)) {
    return false;
  }

  throw new Error(`Invalid boolean for ${name}: ${process.env[name]}`);
}

function normalizeOkxExtensionId(value, label = "OKX extension ID") {
  const trimmedValue = String(value ?? "").trim();
  if (!trimmedValue) {
    return DEFAULT_OKX_EXTENSION_ID;
  }

  let candidate = trimmedValue;
  if (/^chrome-extension:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).hostname;
    } catch {
      throw new Error(`Invalid ${label}: ${trimmedValue}`);
    }
  }

  const extensionId = candidate.toLowerCase();
  if (!OKX_EXTENSION_ID_PATTERN.test(extensionId)) {
    throw new Error(`Invalid ${label}: ${trimmedValue}. Expected a 32-character Chrome extension ID.`);
  }

  return extensionId;
}

function parseArgs(argv) {
  const hasEnvLimit = hasEnvValue("AXIS_LIMIT");
  const hasEnvRange = hasEnvValue("AXIS_START_INDEX") || hasEnvValue("AXIS_END_INDEX");
  let hasCliLimit = false;
  let hasCliRange = false;

  const options = {
    apiBase: getEnvString("AXIS_API_BASE", DEFAULTS.apiBase).replace(/\/$/, ""),
    concurrency: getEnvPositiveInteger("AXIS_CONCURRENCY", DEFAULTS.concurrency),
    cookieErrorOutput: "",
    cookieOutput: DEFAULTS.cookieOutput,
    cookieTimeoutMs: getEnvPositiveInteger("AXIS_TIMEOUT_MS", DEFAULTS.cookieTimeoutMs),
    cookieTxtOutput: "",
    endIndex: getEnvPositiveInteger("AXIS_END_INDEX", DEFAULTS.endIndex),
    envFile: "",
    hasExplicitLimit: hasEnvLimit,
    hasExplicitRange: hasEnvRange,
    interactive: getEnvBoolean("AXIS_INTERACTIVE", argv.length === 0),
    keepOpen: false,
    limit: getEnvPositiveInteger("AXIS_LIMIT", DEFAULTS.limit),
    okxExtensionId: normalizeOkxExtensionId(process.env.OKX_EXTENSION_ID ?? DEFAULT_OKX_EXTENSION_ID),
    okxPassword: process.env.OKX_PASSWORD ?? "",
    signErrorOutput: "",
    signOutput: DEFAULTS.signOutput,
    signTimeoutMs: DEFAULTS.signTimeoutMs,
    startIndex: getEnvPositiveInteger("AXIS_START_INDEX", DEFAULTS.startIndex),
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    switch (arg) {
      case "--limit":
        hasCliLimit = true;
        options.hasExplicitLimit = true;
        options.limit = parsePositiveInteger(argv[++index], "--limit");
        break;
      case "--start-index":
        hasCliRange = true;
        options.hasExplicitRange = true;
        options.startIndex = parsePositiveInteger(argv[++index], "--start-index");
        break;
      case "--end-index":
        hasCliRange = true;
        options.hasExplicitRange = true;
        options.endIndex = parsePositiveInteger(argv[++index], "--end-index");
        break;
      case "--concurrency":
        options.concurrency = parsePositiveInteger(argv[++index], "--concurrency");
        break;
      case "--api-base":
        options.apiBase = requireValue(argv[++index], "--api-base").replace(/\/$/, "");
        break;
      case "--env-file":
        options.envFile = requireValue(argv[++index], "--env-file");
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
      case "--cookie-output":
        options.cookieOutput = requireValue(argv[++index], "--cookie-output");
        break;
      case "--cookie-txt-output":
        options.cookieTxtOutput = requireValue(argv[++index], "--cookie-txt-output");
        break;
      case "--cookie-error-output":
        options.cookieErrorOutput = requireValue(argv[++index], "--cookie-error-output");
        break;
      case "--cookie-timeout-ms":
        options.cookieTimeoutMs = parsePositiveInteger(argv[++index], "--cookie-timeout-ms");
        break;
      case "--sign-output":
        options.signOutput = requireValue(argv[++index], "--sign-output");
        break;
      case "--sign-error-output":
        options.signErrorOutput = requireValue(argv[++index], "--sign-error-output");
        break;
      case "--sign-timeout-ms":
        options.signTimeoutMs = parsePositiveInteger(argv[++index], "--sign-timeout-ms");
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
    throw new Error("Use either AXIS_LIMIT or AXIS_START_INDEX/AXIS_END_INDEX in the ENV file, not both");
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
  node scripts/run-axis-login-and-sign.mjs [options]

Runs two stages for the same profiles:
  1. Check/recover the Axis session and connect OKX when needed
  2. Open Portfolio -> History and sign every unsigned task

Options:
  --limit <number>             Number of profiles. Default: ${DEFAULTS.limit}
  --start-index <n>            1-based start index. Default: ${DEFAULTS.startIndex}
  --end-index <n>              1-based end index. Default: ${DEFAULTS.endIndex}
  --concurrency <n>            Parallel profile workers. Default: ${DEFAULTS.concurrency}
  --api-base <url>             GPM API base URL. Default: ${DEFAULTS.apiBase}
  --env-file <path>            ENV config file. Default: axis-cookies.env
  --okx-extension-id <id>      OKX Wallet extension ID
  --okx-password <text>        Prefer OKX_PASSWORD in ENV instead
  --cookie-output <path>       Session-stage JSON. Default: ${DEFAULTS.cookieOutput}
  --cookie-txt-output <path>   Session-stage cookie TXT path
  --cookie-error-output <path> Session-stage failed-profile JSON path
  --cookie-timeout-ms <n>      Session recovery timeout. Default: ${DEFAULTS.cookieTimeoutMs}
  --sign-output <path>         Sign-stage JSON. Default: ${DEFAULTS.signOutput}
  --sign-error-output <path>   Sign-stage partial/error JSON path
  --sign-timeout-ms <n>        Sign recovery timeout. Default: ${DEFAULTS.signTimeoutMs}
  --keep-open                  Keep profiles open after the sign stage
  --interactive                Prompt once for shared run settings
  --help, -h                   Show this help
`.trim();

  process.stdout.write(`${helpText}\n`);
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

async function promptForOptions(options) {
  if (!options.interactive) {
    return options;
  }

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  let promptValues;
  try {
    process.stdout.write("Nhap thong tin chay login/connect + sign task.\n");

    const startAnswer = await rl.question(`Start index [${options.startIndex}]: `);
    const startIndex = startAnswer.trim()
      ? parsePositiveInteger(startAnswer.trim(), "start index")
      : options.startIndex;

    const endAnswer = await rl.question(`End index [${options.endIndex}]: `);
    const endIndex = endAnswer.trim()
      ? parsePositiveInteger(endAnswer.trim(), "end index")
      : options.endIndex;

    if (endIndex < startIndex) {
      throw new Error("End index must be greater than or equal to start index");
    }

    const concurrencyAnswer = await rl.question(`Concurrency [${options.concurrency}]: `);
    const concurrency = concurrencyAnswer.trim()
      ? parsePositiveInteger(concurrencyAnswer.trim(), "concurrency")
      : options.concurrency;

    const okxExtensionAnswer = await rl.question(`OKX extension ID [${options.okxExtensionId}]: `);
    const okxExtensionId = okxExtensionAnswer.trim()
      ? normalizeOkxExtensionId(okxExtensionAnswer.trim(), "OKX extension ID")
      : options.okxExtensionId;

    promptValues = {
      concurrency,
      endIndex,
      hasExplicitLimit: false,
      hasExplicitRange: true,
      limit: endIndex - startIndex + 1,
      okxExtensionId,
      startIndex,
    };
  } finally {
    rl.close();
  }

  const okxPassword = options.okxPassword
    || await promptSecret("OKX wallet password [optional]: ", { allowEmpty: true });

  return {
    ...options,
    ...promptValues,
    okxPassword,
  };
}

function getProfileSelectionArgs(options) {
  if (options.hasExplicitLimit) {
    return ["--limit", String(options.limit)];
  }

  return [
    "--start-index",
    String(options.startIndex),
    "--end-index",
    String(options.endIndex),
  ];
}

function isRunningWithNode() {
  return Boolean(process.argv0 && process.argv0.toLowerCase().includes("node"));
}

function getChildCommand(scriptName, exeName) {
  if (isRunningWithNode()) {
    const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
    const scriptsDir = dirname(entryPath);
    return {
      argsPrefix: [join(scriptsDir, scriptName)],
      command: process.execPath,
    };
  }

  return {
    argsPrefix: [],
    command: join(dirname(process.execPath), exeName),
  };
}

async function runChild(label, child, args, env) {
  await access(child.command);
  process.stdout.write(`\n[combined] ${label}\n`);

  const exitCode = await new Promise((resolvePromise, rejectPromise) => {
    const childProcess = spawn(child.command, [...child.argsPrefix, ...args], {
      cwd: process.cwd(),
      env,
      shell: false,
      stdio: "inherit",
      windowsHide: true,
    });

    childProcess.on("error", rejectPromise);
    childProcess.on("exit", (code) => resolvePromise(code ?? 1));
  });

  if (exitCode !== 0) {
    throw new Error(`${label} failed with exit code ${exitCode}`);
  }
}

function buildCookieArgs(options) {
  const args = [
    ...getProfileSelectionArgs(options),
    "--concurrency",
    String(options.concurrency),
    "--api-base",
    options.apiBase,
    "--timeout-ms",
    String(options.cookieTimeoutMs),
    "--output",
    options.cookieOutput,
    "--okx-extension-id",
    options.okxExtensionId,
    "--skip-env-file",
  ];

  if (options.envFile) {
    args.push("--env-file", options.envFile);
  }
  if (options.cookieTxtOutput) {
    args.push("--txt-output", options.cookieTxtOutput);
  }
  if (options.cookieErrorOutput) {
    args.push("--error-output", options.cookieErrorOutput);
  }

  return args;
}

function buildSignArgs(options) {
  const args = [
    ...getProfileSelectionArgs(options),
    "--concurrency",
    String(options.concurrency),
    "--api-base",
    options.apiBase,
    "--timeout-ms",
    String(options.signTimeoutMs),
    "--output",
    options.signOutput,
    "--skip-env-file",
  ];

  if (options.signErrorOutput) {
    args.push("--error-output", options.signErrorOutput);
  }
  if (options.keepOpen) {
    args.push("--keep-open");
  }

  return args;
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.includes("--help") && !argv.includes("-h")) {
    await loadEnvConfig({
      argv,
      defaultFileName: "axis-cookies.env",
    });
  }

  const options = await promptForOptions(parseArgs(argv));
  const childEnv = {
    ...process.env,
    AXIS_INTERACTIVE: "0",
    OKX_EXTENSION_ID: options.okxExtensionId,
    OKX_PASSWORD: options.okxPassword,
  };

  await runChild(
    "Stage 1/2 - checking Axis session and connecting wallet when needed",
    getChildCommand("get-axis-cookies-batch.mjs", "axis-cookies.exe"),
    buildCookieArgs(options),
    childEnv,
  );

  await runChild(
    "Stage 2/2 - signing Portfolio History tasks",
    getChildCommand("sign-axis-history-batch.mjs", "axis-sign-tasks.exe"),
    buildSignArgs(options),
    childEnv,
  );

  process.stdout.write("\n[combined] Login/connect + sign flow completed.\n");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[combined] Fatal: ${message}\n`);
  process.exitCode = 1;
});
