import { build as esbuild } from "esbuild";
import JavaScriptObfuscator from "javascript-obfuscator";
import { access, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SEA_SENTINEL_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(rootDir, "dist");
const buildDir = resolve(distDir, "build");
const releaseDir = resolve(distDir, "release");
const envExamplePath = resolve(rootDir, "axis-cookies.env.example");
const gasEnvExamplePath = resolve(rootDir, "axis-gas.env.example");
const postjectPath = resolve(
  rootDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "postject.cmd" : "postject",
);
const apps = [
  {
    entryPath: resolve(rootDir, "scripts", "get-axis-cookies-batch.mjs"),
    exeName: "axis-cookies.exe",
    name: "axis-cookies",
  },
  {
    entryPath: resolve(rootDir, "scripts", "sign-axis-history-batch.mjs"),
    exeName: "axis-sign-tasks.exe",
    name: "axis-sign-tasks",
  },
  {
    entryPath: resolve(rootDir, "scripts", "run-axis-login-and-sign.mjs"),
    exeName: "axis-login-and-sign.exe",
    name: "axis-login-and-sign",
  },
  {
    entryPath: resolve(rootDir, "scripts", "get-axis-wallet-addresses-batch.mjs"),
    exeName: "axis-wallet-addresses.exe",
    name: "axis-wallet-addresses",
  },
  {
    entryPath: resolve(rootDir, "scripts", "get-axis-wallet-addresses-from-cookies.mjs"),
    exeName: "axis-wallet-addresses-from-cookies.exe",
    name: "axis-wallet-addresses-from-cookies",
  },
  {
    entryPath: resolve(rootDir, "scripts", "backup-axis-wallet-phrases-batch.mjs"),
    exeName: "axis-backup-phrases.exe",
    name: "axis-backup-phrases",
  },
  {
    entryPath: resolve(rootDir, "scripts", "get-axis-cookies-and-backup-phrases-batch.mjs"),
    exeName: "axis-cookies-and-backup-phrases.exe",
    name: "axis-cookies-and-backup-phrases",
  },
  {
    entryPath: resolve(rootDir, "scripts", "send-base-gas-batch.mjs"),
    exeName: "axis-send-gas.exe",
    name: "axis-send-gas",
  },
].map((app) => ({
  ...app,
  bundlePath: resolve(buildDir, `${app.name}.bundle.cjs`),
  obfuscatedBundlePath: resolve(buildDir, `${app.name}.bundle.obfuscated.cjs`),
  releaseExePath: resolve(releaseDir, app.exeName),
  seaBlobPath: resolve(buildDir, `${app.name}.blob`),
  seaConfigPath: resolve(buildDir, `${app.name}.sea-config.json`),
}));

function log(message) {
  process.stdout.write(`[build:exe] ${message}\n`);
}

function quoteWindowsArgument(value) {
  if (!/[\s"]/u.test(value)) {
    return value;
  }

  return `"${value.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/g, "$1$1")}"`;
}

async function assertExists(path, description) {
  try {
    await access(path, constants.F_OK);
  } catch (error) {
    throw new Error(`${description} not found: ${path}`);
  }
}

async function runCommand(command, args, cwd = rootDir) {
  await new Promise((resolvePromise, rejectPromise) => {
    const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
    const child = needsShell
      ? spawn(
        process.env.ComSpec || "cmd.exe",
        ["/d", "/s", "/c", [quoteWindowsArgument(command), ...args.map(quoteWindowsArgument)].join(" ")],
        {
          cwd,
          shell: false,
          stdio: "inherit",
          windowsHide: true,
        },
      )
      : spawn(command, args, {
        cwd,
        shell: false,
        stdio: "inherit",
        windowsHide: true,
      });

    child.on("error", rejectPromise);
    child.on("exit", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }

      rejectPromise(new Error(`Command failed with exit code ${code}: ${command}`));
    });
  });
}

async function readPackageJson() {
  const content = await readFile(resolve(rootDir, "package.json"), "utf8");
  return JSON.parse(content);
}

async function cleanOutput() {
  await rm(distDir, { force: true, recursive: true });
  await mkdir(buildDir, { recursive: true });
  await mkdir(releaseDir, { recursive: true });
}

async function bundleEntry(app) {
  log(`Bundling ${app.name}`);
  await esbuild({
    banner: {
      js: 'const { createRequire } = require("node:module"); require = createRequire(__filename);',
    },
    bundle: true,
    entryPoints: [app.entryPath],
    external: ["playwright-core"],
    format: "cjs",
    legalComments: "none",
    minify: true,
    outfile: app.bundlePath,
    platform: "node",
    target: "node24",
  });
}

async function obfuscateBundle(app) {
  log(`Obfuscating ${app.name}`);
  const bundledCode = await readFile(app.bundlePath, "utf8");
  const result = JavaScriptObfuscator.obfuscate(bundledCode, {
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    identifierNamesGenerator: "hexadecimal",
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: false,
    stringArray: true,
    stringArrayEncoding: ["base64"],
    stringArrayThreshold: 1,
    unicodeEscapeSequence: false,
  });

  await writeFile(app.obfuscatedBundlePath, result.getObfuscatedCode(), "utf8");
}

async function writeSeaConfig(app) {
  log(`Writing SEA config for ${app.name}`);
  const config = {
    disableExperimentalSEAWarning: true,
    main: app.obfuscatedBundlePath,
    output: app.seaBlobPath,
    useCodeCache: true,
  };

  await writeFile(app.seaConfigPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

async function buildSeaBlob(app) {
  log(`Generating SEA blob for ${app.name}`);
  await runCommand(process.execPath, ["--experimental-sea-config", app.seaConfigPath]);
}

async function injectBlob(app) {
  log(`Copying node runtime for ${app.exeName}`);
  await copyFile(process.execPath, app.releaseExePath);

  log(`Injecting SEA blob into ${app.exeName}`);
  await runCommand(postjectPath, [
    app.releaseExePath,
    "NODE_SEA_BLOB",
    app.seaBlobPath,
    "--sentinel-fuse",
    SEA_SENTINEL_FUSE,
  ]);
}

async function copyRuntimeDependencies() {
  const packageJson = await readPackageJson();
  const dependencies = Object.keys(packageJson.dependencies ?? {});

  if (dependencies.length === 0) {
    return;
  }

  log(`Copying runtime dependencies: ${dependencies.join(", ")}`);
  const nodeModulesTargetDir = resolve(releaseDir, "node_modules");
  await mkdir(nodeModulesTargetDir, { recursive: true });

  for (const dependency of dependencies) {
    const sourcePath = resolve(rootDir, "node_modules", dependency);
    const targetPath = resolve(nodeModulesTargetDir, dependency);
    await assertExists(sourcePath, `Dependency ${dependency}`);
    await mkdir(dirname(targetPath), { recursive: true });
    await cp(sourcePath, targetPath, {
      force: true,
      recursive: true,
    });
  }
}

function buildStandardLauncher(exeName) {
  return [
    "@echo off",
    "setlocal",
    `\"%~dp0${exeName}\" %*`,
    "set \"EXIT_CODE=%ERRORLEVEL%\"",
    "if not \"%EXIT_CODE%\"==\"0\" (",
    "  echo.",
    "  echo Script loi voi ma %EXIT_CODE%.",
    "  echo Hay dam bao GPMLogin dang mo va Local API da san sang, roi chay lai.",
    "  echo %CMDCMDLINE% | findstr /I /C:\" /c \" >nul",
    "  if not errorlevel 1 pause",
    ")",
    "exit /b %EXIT_CODE%",
    "",
  ].join("\r\n");
}

function buildRetryLauncher(exeName, runFolderFilter, errorFileName) {
  return [
    "@echo off",
    "setlocal",
    "set \"BASE_DIR=%~dp0\"",
    `set \"RETRY_FILE=%BASE_DIR%${errorFileName}\"`,
    "",
    `for /f "usebackq delims=" %%F in (\`powershell -NoProfile -Command "$latest = Get-ChildItem -Path '%BASE_DIR%' -Directory -Filter '${runFolderFilter}' | ForEach-Object { Get-Item -LiteralPath (Join-Path $_.FullName '${errorFileName}') -ErrorAction SilentlyContinue } | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($latest) { Write-Output $latest.FullName }"\`) do set "RETRY_FILE=%%F"`,
    "",
    `\"%~dp0${exeName}\" --retry-errors-from \"%RETRY_FILE%\" %*`,
    "set \"EXIT_CODE=%ERRORLEVEL%\"",
    "if not \"%EXIT_CODE%\"==\"0\" (",
    "  echo.",
    "  echo Script loi voi ma %EXIT_CODE%.",
    "  echo Hay dam bao GPMLogin dang mo va Local API da san sang, roi chay lai.",
    "  echo %CMDCMDLINE% | findstr /I /C:\" /c \" >nul",
    "  if not errorlevel 1 pause",
    ")",
    "exit /b %EXIT_CODE%",
    "",
  ].join("\r\n");
}

function buildDisconnectWalletRangeLauncher() {
  return [
    "@echo off",
    "setlocal",
    "",
    "pushd \"%~dp0\"",
    "",
    "echo Chay disconnect wallet tren Axis theo khoang profile.",
    "echo GPMLogin can duoc mo san truoc khi chay.",
    "echo.",
    "",
    "set \"START_INDEX=1\"",
    "set /p \"START_INDEX=Start index [1]: \"",
    "if not defined START_INDEX set \"START_INDEX=1\"",
    "",
    "set \"END_INDEX=200\"",
    "set /p \"END_INDEX=End index [200]: \"",
    "if not defined END_INDEX set \"END_INDEX=200\"",
    "",
    "set \"CONCURRENCY=1\"",
    "set /p \"CONCURRENCY=Concurrency [1]: \"",
    "if not defined CONCURRENCY set \"CONCURRENCY=1\"",
    "",
    "echo.",
    "choice /C YN /N /M \"Lay lai cookie sau khi disconnect? [Y/N]: \"",
    "if errorlevel 2 (",
    "  set \"REGET_COOKIE=N\"",
    ") else (",
    "  set \"REGET_COOKIE=Y\"",
    ")",
    "",
    "if /I \"%REGET_COOKIE%\"==\"Y\" (",
    "  echo.",
    "  set \"OKX_EXTENSION_ID=\"",
    "  set /p \"OKX_EXTENSION_ID=OKX extension ID [default/config]: \"",
    "  echo.",
    "  :prompt_okx_password",
    "  set \"OKX_PASSWORD=\"",
    "  for /f \"usebackq delims=\" %%P in (`powershell -NoProfile -Command \"$pw = Read-Host 'OKX wallet password' -AsSecureString; $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pw); try { [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) } finally { if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) } }\"`) do set \"OKX_PASSWORD=%%P\"",
    "  if not defined OKX_PASSWORD (",
    "    echo Mat khau OKX khong duoc de trong. Vui long nhap lai.",
    "    echo.",
    "    goto prompt_okx_password",
    "  )",
    ")",
    "",
    "echo.",
    "echo Dang chay disconnect wallet tu profile %START_INDEX% den %END_INDEX% voi %CONCURRENCY% luong...",
    "\"%~dp0axis-cookies.exe\" --disconnect-wallet --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY%",
    "set \"EXIT_CODE=%ERRORLEVEL%\"",
    "if not \"%EXIT_CODE%\"==\"0\" goto finish",
    "",
    "if /I \"%REGET_COOKIE%\"==\"Y\" (",
    "  echo.",
    "  echo Dang xoa cookie cu truoc khi chay lai luong get-cookie voi %CONCURRENCY% luong...",
    "  \"%~dp0axis-cookies.exe\" --clear-required-cookies --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY%",
    "  set \"EXIT_CODE=%ERRORLEVEL%\"",
    "  if not \"%EXIT_CODE%\"==\"0\" goto finish",
    "",
    "  echo.",
    "  echo Dang chay lai luong get-cookie tu profile %START_INDEX% den %END_INDEX% voi %CONCURRENCY% luong...",
    "  if defined OKX_EXTENSION_ID (",
    "    \"%~dp0axis-cookies.exe\" --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY% --okx-extension-id \"%OKX_EXTENSION_ID%\" --okx-password \"%OKX_PASSWORD%\"",
    "  ) else (",
    "    \"%~dp0axis-cookies.exe\" --start-index %START_INDEX% --end-index %END_INDEX% --concurrency %CONCURRENCY% --okx-password \"%OKX_PASSWORD%\"",
    "  )",
    "  set \"EXIT_CODE=%ERRORLEVEL%\"",
    ")",
    "",
    ":finish",
    "echo.",
    "if \"%EXIT_CODE%\"==\"0\" (",
    "  echo Done.",
    ") else (",
    "  echo Failed with exit code %EXIT_CODE%.",
    ")",
    "",
    "pause",
    "popd",
    "exit /b %EXIT_CODE%",
    "",
  ].join("\r\n");
}

async function writeReleaseLaunchers() {
  log("Writing release launchers");
  const envExample = await readFile(envExamplePath, "utf8");
  const gasEnvExample = await readFile(gasEnvExamplePath, "utf8");
  const walletAddressLauncher = await readFile(resolve(rootDir, "run-axis-wallet-addresses.cmd"), "utf8");
  const walletAddressFromCookiesLauncher = await readFile(
    resolve(rootDir, "run-axis-wallet-addresses-from-cookies.cmd"),
    "utf8",
  );
  const readme = [
    "Axis Cookies Windows release",
    "",
    "- run-axis-cookies.cmd: get Axis cookies. Reads axis-cookies.env.",
    "- run-axis-wallet-addresses.cmd: use the dedicated address-only flow to export public Axis Deposit wallet addresses without opening the private-key export screen.",
    "- run-axis-wallet-addresses-from-cookies.cmd: request the Privy sessions API using an existing cookie file and export embedded Ethereum addresses.",
    "- run-axis-backup-phrases.cmd: back up phrases and Deposit wallet addresses with parallel profile workers and a serialized clipboard lock.",
    "- retry-axis-backup-phrases.cmd: retry failed phrase-backup profiles from the newest axis-wallet-phrases-* folder.",
    "- run-axis-cookies-and-backup-phrases.cmd: get cookies and back up phrases in the same GPM profile session, with at most one OKX unlock/connect flow.",
    "- retry-axis-cookies-and-backup-phrases.cmd: retry failed combined profiles from the newest axis-cookies-and-phrases-* folder.",
    "- retry-axis-cookies.cmd: retry failed cookie profiles from the newest axis-cookies-* output folder.",
    "- run-axis-login-and-sign.cmd: prepare Axis login/wallet sessions, then sign Portfolio History tasks.",
    "- run-axis-sign-tasks.cmd: sign Portfolio History tasks using the existing logged-in session.",
    "- retry-axis-sign-tasks.cmd: retry partial/error sign-task profiles from the newest axis-sign-tasks-* output folder.",
    "- run-axis-send-gas.cmd: dry-run or send fixed native ETH on Base using GPM source profiles and walletAddress.xlsx.",
    "- disconnect-wallet-range.bat: disconnect wallets by profile range and optionally get cookies again.",
    "- Keep the node_modules folder next to the executable.",
    "- GPM Login must already be installed and its local API must be reachable.",
    "- Edit axis-cookies.env to configure start/end profile, concurrency, OKX extension ID, and OKX password.",
    "- axis-cookies.env.example is included as a clean template.",
    "- Outputs are written into this release folder when you launch via the .cmd files.",
    "",
  ].join("\r\n");

  await writeFile(resolve(releaseDir, "run-axis-cookies.cmd"), buildStandardLauncher("axis-cookies.exe"), "utf8");
  await writeFile(resolve(releaseDir, "run-axis-wallet-addresses.cmd"), walletAddressLauncher, "utf8");
  await writeFile(
    resolve(releaseDir, "run-axis-wallet-addresses-from-cookies.cmd"),
    walletAddressFromCookiesLauncher,
    "utf8",
  );
  await writeFile(
    resolve(releaseDir, "run-axis-backup-phrases.cmd"),
    buildStandardLauncher("axis-backup-phrases.exe"),
    "utf8",
  );
  await writeFile(
    resolve(releaseDir, "retry-axis-backup-phrases.cmd"),
    buildRetryLauncher("axis-backup-phrases.exe", "axis-wallet-phrases-*", "axis-wallet-phrases.errors.json"),
    "utf8",
  );
  await writeFile(
    resolve(releaseDir, "run-axis-cookies-and-backup-phrases.cmd"),
    buildStandardLauncher("axis-cookies-and-backup-phrases.exe"),
    "utf8",
  );
  await writeFile(
    resolve(releaseDir, "retry-axis-cookies-and-backup-phrases.cmd"),
    buildRetryLauncher(
      "axis-cookies-and-backup-phrases.exe",
      "axis-cookies-and-phrases-*",
      "axis-wallet-phrases.errors.json",
    ),
    "utf8",
  );
  await writeFile(
    resolve(releaseDir, "run-axis-login-and-sign.cmd"),
    buildStandardLauncher("axis-login-and-sign.exe"),
    "utf8",
  );
  await writeFile(
    resolve(releaseDir, "retry-axis-cookies.cmd"),
    buildRetryLauncher("axis-cookies.exe", "axis-cookies-*", "axis-cookies.errors.json"),
    "utf8",
  );
  await writeFile(resolve(releaseDir, "run-axis-sign-tasks.cmd"), buildStandardLauncher("axis-sign-tasks.exe"), "utf8");
  await writeFile(resolve(releaseDir, "run-axis-send-gas.cmd"), buildStandardLauncher("axis-send-gas.exe"), "utf8");
  await writeFile(
    resolve(releaseDir, "retry-axis-sign-tasks.cmd"),
    buildRetryLauncher("axis-sign-tasks.exe", "axis-sign-tasks-*", "axis-sign-tasks.errors.json"),
    "utf8",
  );
  await writeFile(resolve(releaseDir, "disconnect-wallet-range.bat"), buildDisconnectWalletRangeLauncher(), "utf8");
  await writeFile(resolve(releaseDir, "README.txt"), readme, "utf8");
  await writeFile(resolve(releaseDir, "axis-cookies.env"), envExample, "utf8");
  await writeFile(resolve(releaseDir, "axis-cookies.env.example"), envExample, "utf8");
  await writeFile(resolve(releaseDir, "axis-gas.env"), gasEnvExample, "utf8");
  await writeFile(resolve(releaseDir, "axis-gas.env.example"), gasEnvExample, "utf8");
}

async function main() {
  for (const app of apps) {
    await assertExists(app.entryPath, `${app.name} entry script`);
  }
  await assertExists(envExamplePath, "ENV config example");
  await assertExists(gasEnvExamplePath, "Gas ENV config example");
  await assertExists(resolve(rootDir, "node_modules", "playwright-core"), "playwright-core");
  await assertExists(postjectPath, "postject executable");

  await cleanOutput();
  for (const app of apps) {
    await bundleEntry(app);
    await obfuscateBundle(app);
    await writeSeaConfig(app);
    await buildSeaBlob(app);
    await injectBlob(app);
  }
  await copyRuntimeDependencies();
  await writeReleaseLaunchers();

  log(`Done. Release is available at ${releaseDir}`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[build:exe] Fatal: ${message}\n`);
  process.exitCode = 1;
});
