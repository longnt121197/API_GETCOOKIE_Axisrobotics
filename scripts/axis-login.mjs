/**
 * axis-login.mjs
 *
 * Shared Axis login / wallet-connect module.
 *
 * Extracted from get-axis-cookies-batch.mjs so that any script
 * (export-keys, sign-tasks, etc.) can import a single function
 * to automatically log in via OKX Wallet.
 *
 * Usage:
 *   import {
 *     configureLogger,
 *     runAxisWalletConnectFlow,
 *     waitForAxisConnectedWalletWithReloads,
 *     ...
 *   } from "./axis-login.mjs";
 */

import { chromium } from "playwright-core";
import process from "node:process";
import readline from "node:readline";

// ═══════════════════════════════════════════════════════════════════
//  Module-level state
// ═══════════════════════════════════════════════════════════════════

let _logFn = (message) => {
  process.stderr.write(`${new Date().toISOString()} ${message}\n`);
};

const WALLET_FLOW_LOCK = {
  tail: Promise.resolve(),
};

// ═══════════════════════════════════════════════════════════════════
//  Constants
// ═══════════════════════════════════════════════════════════════════

const REQUIRED_COOKIE_NAMES = [
  "privy-session",
  "privy-token",
  "axis_session",
];
const OPTIONAL_COOKIE_NAMES = [
  "privy-access-token",
  "privy-refresh-token",
];
const RELEVANT_COOKIE_NAMES = [
  ...REQUIRED_COOKIE_NAMES,
  ...OPTIONAL_COOKIE_NAMES,
];

const AXIS_WALLET_ADDRESS_PATTERN = /0x[a-fA-F0-9]{4,}\.\.\.[a-fA-F0-9]{4,}/;
const AXIS_DISCONNECT_LABELS = ["Log out", "Logout", "Disconnect", "Disconnect Wallet"];

const DEFAULT_OKX_EXTENSION_ID = "mcohilncbfahbmgdjkbpemcciiolgcge";
const OKX_EXTENSION_ID_PATTERN = /^[a-p]{32}$/i;

const OKX_POPUP_DETECTION_TIMEOUT_MS = 60_000;
const OKX_ACTION_PAGE_TIMEOUT_MS = 60_000;
const OKX_PROVIDER_RESULT_TIMEOUT_MS = 25_000;
const OKX_FOLLOW_UP_STAGE_TIMEOUT_MS = 60_000;
const OKX_SIGNATURE_CONFIRM_TIMEOUT_MS = 45_000;
const OKX_POST_ACTION_SETTLE_MS = 5_000;
const MAX_OKX_ACTION_ROUNDS = 3;

const MAX_AXIS_OKX_PROVIDER_ATTEMPTS = 3;
const MAX_AXIS_CONNECT_FLOW_ATTEMPTS = 2;
const AXIS_WALLET_CHOOSER_TIMEOUT_MS = 10_000;
const AXIS_WALLET_CHOOSER_RELOAD_ATTEMPTS = 3;
const AXIS_LOGIN_PAGE_READY_TIMEOUT_MS = 15_000;
const AXIS_COOKIE_RELOAD_ATTEMPTS = 3;
const AXIS_COOKIE_POLL_INTERVAL_MS = 1_500;

const DEFAULT_PER_PAGE = 100;

// ═══════════════════════════════════════════════════════════════════
//  Logger
// ═══════════════════════════════════════════════════════════════════

function configureLogger(fn) {
  _logFn = fn;
}

function log(message) {
  _logFn(message);
}

function walletLog(profileLabel, message) {
  log(`[${profileLabel}] [wallet] ${message}`);
}

// ═══════════════════════════════════════════════════════════════════
//  Utility functions
// ═══════════════════════════════════════════════════════════════════

async function delay(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function shortPause(ms = 1_500) {
  await delay(ms);
}

function maskValue(value) {
  return "*".repeat(value.length);
}

// ═══════════════════════════════════════════════════════════════════
//  Network / GPM API functions
// ═══════════════════════════════════════════════════════════════════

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
        throw new Error(
          `Cannot connect to GPM local API at ${url}${suffix}. Open GPMLogin first, then try again.`,
        );
      }

      throw error;
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function assertGpmApiReady(apiBase, sort = 2) {
  const url = new URL("/api/v3/profiles", apiBase);
  url.searchParams.set("page", "1");
  url.searchParams.set("per_page", "1");
  url.searchParams.set("sort", String(sort));
  await fetchJson(url.toString(), 10_000);
}

async function listProfiles({ apiBase, limit, sort }) {
  const collected = [];
  let page = 1;

  while (collected.length < limit) {
    const url = new URL("/api/v3/profiles", apiBase);
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", String(DEFAULT_PER_PAGE));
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

// ═══════════════════════════════════════════════════════════════════
//  Browser functions
// ═══════════════════════════════════════════════════════════════════

function normalizeRemoteDebuggingAddress(address) {
  if (!address) {
    throw new Error("GPM response did not include remote_debugging_address");
  }

  if (/^https?:\/\//i.test(address) || /^wss?:\/\//i.test(address)) {
    return address;
  }

  return `http://${address}`;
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

// ═══════════════════════════════════════════════════════════════════
//  Cookie functions (needed by login flow detection)
// ═══════════════════════════════════════════════════════════════════

function buildCookieHeader(cookiesByName) {
  return RELEVANT_COOKIE_NAMES.map((name) => {
    const cookie = cookiesByName.get(name);
    if (!cookie) {
      return null;
    }

    return `${cookie.name}=${cookie.value}`;
  }).filter(Boolean).join("; ");
}

function collectRequiredCookies(cookies) {
  const cookiesByName = new Map(
    cookies
      .filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name))
      .map((cookie) => [cookie.name, cookie]),
  );

  const missing = REQUIRED_COOKIE_NAMES.filter((name) => !cookiesByName.has(name));
  if (missing.length > 0) {
    return null;
  }

  return {
    cookies: RELEVANT_COOKIE_NAMES
      .filter((name) => cookiesByName.has(name))
      .map((name) => cookiesByName.get(name)),
    cookieHeader: buildCookieHeader(cookiesByName),
  };
}

async function tryGetRequiredCookies(context, targetUrl) {
  // Read every context cookie so the exported header also includes the
  // HttpOnly Privy access/refresh cookies scoped to privy.axisrobotics.ai.
  const cookies = await context.cookies();
  return collectRequiredCookies(cookies);
}

async function waitForCookies(context, page, targetUrl, timeoutMs, profileLabel) {
  const deadline = Date.now() + timeoutMs;
  let lastSeenNames = [];
  let lastLoggedPartialKey = "";
  log(`[${profileLabel}] [cookies] waiting for required Axis auth cookies`);

  while (Date.now() < deadline) {
    const cookies = await context.cookies();
    const cookiesByName = new Map(
      cookies
        .filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name))
        .map((cookie) => [cookie.name, cookie]),
    );
    const foundNames = [...cookiesByName.keys()].sort();
    const missing = REQUIRED_COOKIE_NAMES.filter((name) => !cookiesByName.has(name));

    if (foundNames.join("|") !== lastSeenNames.join("|")) {
      const foundRequiredNames = REQUIRED_COOKIE_NAMES.filter((name) => cookiesByName.has(name));
      log(
        `[${profileLabel}] [cookies] found required ${foundRequiredNames.length}/${REQUIRED_COOKIE_NAMES.length}: ${foundRequiredNames.join(", ") || "none"}`,
      );
      if (foundRequiredNames.length > 0 && missing.length > 0) {
        const partialStateKey = `${foundRequiredNames.join("|")}=>${missing.join("|")}`;
        if (partialStateKey !== lastLoggedPartialKey) {
          lastLoggedPartialKey = partialStateKey;
          await logAuthDiagnostics(
            context,
            page,
            targetUrl,
            profileLabel,
            `partial auth cookies visible (${foundRequiredNames.join(", ")}; missing ${missing.join(", ")})`,
          );
        }
      }
      lastSeenNames = foundNames;
    }

    if (missing.length === 0) {
      return collectRequiredCookies(cookies);
    }
    await delay(AXIS_COOKIE_POLL_INTERVAL_MS);
  }

  const missingSummary = REQUIRED_COOKIE_NAMES
    .filter((name) => !lastSeenNames.includes(name))
    .join(", ");
  await logAuthDiagnostics(
    context,
    page,
    targetUrl,
    profileLabel,
    `timed out waiting for required auth cookies (missing ${missingSummary || "unknown"})`,
  );
  throw new Error(`Missing required auth cookies after timeout: ${missingSummary || "unknown"}`);
}

async function waitForCookiesWithReloads(
  context,
  page,
  targetUrl,
  timeoutMs,
  profileLabel,
  reloadAttempts = AXIS_COOKIE_RELOAD_ATTEMPTS,
) {
  let lastError;

  for (let attempt = 0; attempt <= reloadAttempts; attempt += 1) {
    if (attempt > 0) {
      await reloadPage(page, profileLabel, `missing cookies retry ${attempt}/${reloadAttempts}`);
    }

    const immediateCookies = await tryGetRequiredCookies(context, targetUrl);
    if (immediateCookies) {
      walletLog(profileLabel, `required auth cookies found immediately on attempt ${attempt + 1}`);
      return immediateCookies;
    }

    try {
      return await waitForCookies(context, page, targetUrl, timeoutMs, profileLabel);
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

async function clearRequiredCookiesFromCurrentSession(context, targetUrl, profileLabel) {
  const existingCookies = await context.cookies(targetUrl);
  const cookieNamesToClear = [...new Set(
    existingCookies
      .filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name))
      .map((cookie) => cookie.name),
  )];

  if (cookieNamesToClear.length === 0) {
    walletLog(profileLabel, "no Axis auth cookies found to clear");
    return {
      clearedCount: 0,
      clearedNames: [],
    };
  }

  for (const cookieName of cookieNamesToClear) {
    walletLog(profileLabel, `clearing Axis auth cookie ${cookieName}`);
    await context.clearCookies({ name: cookieName });
  }

  const remainingCookies = await context.cookies(targetUrl);
  const remainingRequiredNames = [...new Set(
    remainingCookies
      .filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name))
      .map((cookie) => cookie.name),
  )];

  if (remainingRequiredNames.length > 0) {
    throw new Error(`Failed to clear Axis auth cookies: ${remainingRequiredNames.join(", ")}`);
  }

  walletLog(profileLabel, `cleared Axis auth cookies: ${cookieNamesToClear.join(", ")}`);
  return {
    clearedCount: cookieNamesToClear.length,
    clearedNames: cookieNamesToClear,
  };
}

// ═══════════════════════════════════════════════════════════════════
//  Auth diagnostics
// ═══════════════════════════════════════════════════════════════════

function summarizeFoundCookies(cookies) {
  const names = cookies.map((cookie) => cookie.name);
  return names.length > 0 ? names.join(", ") : "none";
}

function summarizeList(items, maxItems = 8) {
  if (!Array.isArray(items) || items.length === 0) {
    return "none";
  }

  const visibleItems = items.slice(0, maxItems);
  const remainingCount = items.length - visibleItems.length;
  return remainingCount > 0
    ? `${visibleItems.join(", ")} (+${remainingCount} more)`
    : visibleItems.join(", ");
}

function summarizeRelevantCookieDetails(cookies) {
  const relevantCookies = cookies.filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name));
  if (relevantCookies.length === 0) {
    return "none";
  }

  return relevantCookies
    .map((cookie) => `${cookie.name}@${cookie.domain}${cookie.path}${cookie.httpOnly ? " [httpOnly]" : ""}`)
    .join(", ");
}

async function captureAuthDiagnostics(context, page, targetUrl) {
  const canInspectPage = Boolean(page) && !page.isClosed();
  const [targetCookies, allContextCookies, connectedWalletVisible, continueWithWalletVisible, pageState] = await Promise.all([
    context.cookies(targetUrl).catch(() => []),
    context.cookies().catch(() => []),
    canInspectPage
      ? findVisibleLocator(getAxisConnectedWalletLocators(page)).then((locator) => Boolean(locator)).catch(() => false)
      : Promise.resolve(false),
    canInspectPage ? isAxisContinueWithWalletVisible(page).catch(() => false) : Promise.resolve(false),
    canInspectPage
      ? page.evaluate((relevantNames) => {
        const collectDocumentCookieNames = () => {
          const cookieSource = document.cookie ?? "";
          if (!cookieSource) {
            return [];
          }

          return [...new Set(
            cookieSource
              .split(";")
              .map((part) => part.trim())
              .filter(Boolean)
              .map((part) => part.split("=")[0]?.trim())
              .filter((name) => name && relevantNames.includes(name)),
          )].sort();
        };

        const collectStorageKeys = (storage) => {
          const keys = [];

          for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index);
            if (key && /(privy|axis)/i.test(key)) {
              keys.push(key);
            }
          }

          return keys.sort();
        };

        return {
          currentUrl: location.href,
          documentCookieNames: collectDocumentCookieNames(),
          localStorageKeys: collectStorageKeys(window.localStorage),
          sessionStorageKeys: collectStorageKeys(window.sessionStorage),
        };
      }, RELEVANT_COOKIE_NAMES).catch(() => ({
        currentUrl: "",
        documentCookieNames: [],
        localStorageKeys: [],
        sessionStorageKeys: [],
      }))
      : Promise.resolve({
        currentUrl: "",
        documentCookieNames: [],
        localStorageKeys: [],
        sessionStorageKeys: [],
      }),
  ]);

  const targetCookieNames = [...new Set(
    targetCookies
      .filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name))
      .map((cookie) => cookie.name),
  )].sort();
  const allContextCookieNames = [...new Set(
    allContextCookies
      .filter((cookie) => RELEVANT_COOKIE_NAMES.includes(cookie.name))
      .map((cookie) => cookie.name),
  )].sort();

  return {
    currentUrl: pageState.currentUrl || (canInspectPage ? page.url() : ""),
    missingRequiredNames: REQUIRED_COOKIE_NAMES.filter((name) => !targetCookieNames.includes(name)),
    targetCookieNames,
    allContextCookieNames,
    targetCookieDetails: summarizeRelevantCookieDetails(targetCookies),
    allContextCookieDetails: summarizeRelevantCookieDetails(allContextCookies),
    documentCookieNames: pageState.documentCookieNames,
    localStorageKeys: pageState.localStorageKeys,
    sessionStorageKeys: pageState.sessionStorageKeys,
    connectedWalletVisible,
    continueWithWalletVisible,
  };
}

async function logAuthDiagnostics(context, page, targetUrl, profileLabel, reason) {
  const diagnostics = await captureAuthDiagnostics(context, page, targetUrl);

  log(
    `[${profileLabel}] [auth] ${reason}; missing=${summarizeList(diagnostics.missingRequiredNames)}; targetCookies=${summarizeList(diagnostics.targetCookieNames)}; allContextCookies=${summarizeList(diagnostics.allContextCookieNames)}; connectedWalletVisible=${diagnostics.connectedWalletVisible}; continueWithWalletVisible=${diagnostics.continueWithWalletVisible}; pageUrl=${diagnostics.currentUrl || "unknown"}`,
  );
  log(
    `[${profileLabel}] [auth] cookieDetails target=${diagnostics.targetCookieDetails}; allContext=${diagnostics.allContextCookieDetails}; documentCookie=${summarizeList(diagnostics.documentCookieNames)}; localStorageKeys=${summarizeList(diagnostics.localStorageKeys)}; sessionStorageKeys=${summarizeList(diagnostics.sessionStorageKeys)}`,
  );

  return diagnostics;
}

// ═══════════════════════════════════════════════════════════════════
//  OKX extension configuration
// ═══════════════════════════════════════════════════════════════════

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

function getOkxExtensionOrigin(options) {
  return `chrome-extension://${options.okxExtensionId}`;
}

function getOkxExtensionHomeUrl(options) {
  return `${getOkxExtensionOrigin(options)}/home.html#/unlock`;
}

// ═══════════════════════════════════════════════════════════════════
//  Secret prompt / OKX password
// ═══════════════════════════════════════════════════════════════════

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

// ═══════════════════════════════════════════════════════════════════
//  General Playwright locator helpers
// ═══════════════════════════════════════════════════════════════════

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

  throw new Error(`Timed out waiting for ${description}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function buildTextLocators(page, labels) {
  return labels.map((label) => page.locator(`text=${label}`).first());
}

async function clickLocator(locator, description, profileLabel) {
  walletLog(profileLabel, `clicking ${description}`);
  await locator.click();
  await shortPause(1_500);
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

// ═══════════════════════════════════════════════════════════════════
//  Axis URL helpers
// ═══════════════════════════════════════════════════════════════════

function resolveAxisLoginUrl(targetUrl) {
  const url = new URL(targetUrl);
  url.pathname = "/login";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function resolveAxisHomeUrl(targetUrl) {
  const url = new URL(targetUrl);
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.toString();
}

// ═══════════════════════════════════════════════════════════════════
//  Axis locator factories
// ═══════════════════════════════════════════════════════════════════

function getAxisLastUsedWalletProviderLocators(page) {
  return [
    page.locator("button").filter({ hasText: /Last used/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /Last used/i }).first(),
  ];
}

function getAxisWalletDialogLocators(page) {
  return [
    page.locator("#privy-dialog").first(),
    page.locator('[aria-label="log in or sign up"]').first(),
  ];
}

function getAxisWalletChooserLocators(page) {
  return [
    ...getAxisWalletDialogLocators(page),
    ...getAxisLastUsedWalletProviderLocators(page),
    page.locator("text=/^Log in or sign up$/i").first(),
    page.locator("button").filter({ hasText: /Other wallets/i }).first(),
  ];
}

function getAxisOkxWalletProviderLocators(page) {
  return [
    page.locator("button").filter({ hasText: /OKX Wallet/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /OKX Wallet/i }).first(),
  ];
}

function getAxisConnectedWalletButtonLocators(page) {
  return [
    page.locator("button").filter({ hasText: AXIS_WALLET_ADDRESS_PATTERN }).first(),
  ];
}

function getAxisConnectedWalletLocators(page) {
  return [
    ...getAxisConnectedWalletButtonLocators(page),
    page.locator("span").filter({ hasText: AXIS_WALLET_ADDRESS_PATTERN }).first(),
  ];
}

function getAxisAccountMenuButtonLocators(page) {
  const robotAccountPattern = /^robot\d+\b/i;

  return [
    page.locator("button").filter({ hasText: robotAccountPattern }).first(),
    page.locator('[role="button"]').filter({ hasText: robotAccountPattern }).first(),
    page.locator('button[aria-haspopup="menu"]').last(),
    page.locator('[role="button"][aria-haspopup="menu"]').last(),
  ];
}

function getAxisWalletMenuReadyLocators(page) {
  return [
    ...getAxisDisconnectLocators(page),
    ...getAxisDepositButtonLocators(page),
  ];
}

function getAxisDisconnectLocators(page) {
  return buildTextLocators(page, AXIS_DISCONNECT_LABELS);
}

function getAxisDepositButtonLocators(page) {
  return [
    page.locator("button.udeposit").first(),
    page.locator("button").filter({ hasText: /^\s*Deposit\s*$/i }).first(),
    page.locator('[role="button"]').filter({ hasText: /^\s*Deposit\s*$/i }).first(),
    page.locator("text=/^\\s*Deposit\\s*$/i").first(),
  ];
}

function getAxisContinueWithWalletButton(page) {
  return page.locator("button").filter({ hasText: /Continue with Wallet/i }).first();
}

async function isAxisContinueWithWalletVisible(page) {
  return getAxisContinueWithWalletButton(page).isVisible().catch(() => false);
}

// ═══════════════════════════════════════════════════════════════════
//  Axis wallet state
// ═══════════════════════════════════════════════════════════════════

async function hasAxisConnectedWallet(page, profileLabel = "wallet") {
  const walletLocator = await findVisibleLocator(getAxisConnectedWalletLocators(page));
  if (walletLocator) {
    walletLog(profileLabel, "Axis connected wallet address visible");
    return true;
  }

  const openMenuLocator = await findVisibleLocator(getAxisWalletMenuReadyLocators(page));
  if (openMenuLocator) {
    walletLog(profileLabel, "Axis wallet menu is open (Deposit/Log out visible)");
    return true;
  }

  const accountMenuButton = await findVisibleLocator(getAxisAccountMenuButtonLocators(page));
  if (!accountMenuButton) {
    walletLog(profileLabel, "Axis account menu button is not visible");
    return false;
  }

  walletLog(profileLabel, "opening Axis account menu to verify wallet connection");
  await accountMenuButton.click().catch(() => {});

  const menuLocator = await waitForAnyLocator(
    getAxisWalletMenuReadyLocators(page),
    3_000,
    "Axis wallet menu after opening account menu",
  ).catch(() => null);
  const connected = Boolean(menuLocator);

  walletLog(profileLabel, `Axis wallet connection confirmed from account menu: ${connected}`);
  return connected;
}

async function waitForAxisConnectedWallet(page, profileLabel, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let loggedOutObservations = 0;

  walletLog(profileLabel, `waiting up to ${timeoutMs}ms for Axis connected wallet button`);

  while (Date.now() < deadline) {
    if (await hasAxisConnectedWallet(page, profileLabel)) {
      walletLog(profileLabel, "Axis connected wallet state appeared");
      return true;
    }

    const loginButton = await findVisibleLocator(buildTextLocators(page, ["Log in", "Login"]));
    const continueWalletButton = await findVisibleLocator(buildTextLocators(page, ["Continue with Wallet"]));
    loggedOutObservations = loginButton || continueWalletButton
      ? loggedOutObservations + 1
      : 0;

    if (loggedOutObservations >= 2) {
      walletLog(profileLabel, "Axis login state is visible; wallet is not connected");
      return false;
    }

    await delay(1_000);
  }

  walletLog(profileLabel, "Axis connected wallet button did not appear within wait window");
  return false;
}

async function waitForAxisConnectedWalletWithReloads(
  page,
  profileLabel,
  timeoutMs = 10_000,
  reloadAttempts = 2,
) {
  for (let attempt = 0; attempt <= reloadAttempts; attempt += 1) {
    if (await waitForAxisConnectedWallet(page, profileLabel, timeoutMs)) {
      return true;
    }

    const loginButton = await findVisibleLocator(buildTextLocators(page, ["Log in", "Login"]));
    const continueWalletButton = await findVisibleLocator(buildTextLocators(page, ["Continue with Wallet"]));
    if (loginButton || continueWalletButton) {
      walletLog(profileLabel, "Axis is logged out; skipping connected-wallet reload retries");
      return false;
    }

    if (attempt >= reloadAttempts) {
      break;
    }

    await reloadPage(page, profileLabel, `waiting for Axis connected wallet retry ${attempt + 1}/${reloadAttempts}`);
  }

  return false;
}

// ═══════════════════════════════════════════════════════════════════
//  Axis wallet menu / deposit modal
// ═══════════════════════════════════════════════════════════════════

async function openAxisWalletMenu(page, profileLabel, timeoutMs = 15_000) {
  const existingDisconnectLocator = await findVisibleLocator(getAxisDisconnectLocators(page));
  if (existingDisconnectLocator) {
    walletLog(profileLabel, "Axis wallet menu already open");
    return existingDisconnectLocator;
  }

  walletLog(profileLabel, "opening Axis wallet menu");
  const walletButton = await findVisibleLocator(getAxisConnectedWalletButtonLocators(page));
  const accountMenuButton = walletButton
    ?? await waitForAnyLocator(
      getAxisAccountMenuButtonLocators(page),
      timeoutMs,
      "Axis account menu button",
    );
  await clickLocator(
    accountMenuButton,
    walletButton ? "Axis connected wallet button" : "Axis account menu button",
    profileLabel,
  );
  return waitForAnyLocator(getAxisDisconnectLocators(page), timeoutMs, "Axis wallet disconnect button");
}

async function waitForAxisDepositModal(page, profileLabel, timeoutMs = 20_000) {
  walletLog(profileLabel, "waiting for Axis Deposit & Withdraw modal");
  await waitForAnyLocator(
    [
      page.locator("text=/^Deposit & Withdraw$/i").first(),
      page.locator("text=/^Deposit wallet address$/i").first(),
    ],
    timeoutMs,
    "Axis Deposit & Withdraw modal",
  );
}

async function openAxisDepositModal(page, profileLabel) {
  await openAxisWalletMenu(page, profileLabel);

  const depositLocator = await waitForAnyLocator(
    getAxisDepositButtonLocators(page),
    15_000,
    "Axis Deposit button",
  );
  await clickLocator(depositLocator, "Axis Deposit button", profileLabel);
  await waitForAxisDepositModal(page, profileLabel);
}

// ═══════════════════════════════════════════════════════════════════
//  Axis navigation (login page)
// ═══════════════════════════════════════════════════════════════════

async function openAxisLoginPage(page, targetUrl, profileLabel, reason) {
  const loginUrl = resolveAxisLoginUrl(targetUrl);
  walletLog(profileLabel, `opening Axis login page (${reason}): ${loginUrl}`);
  await page.goto(loginUrl, {
    timeout: 60_000,
    waitUntil: "domcontentloaded",
  });
  await shortPause(2_000);
  const continueWalletButton = getAxisContinueWithWalletButton(page);
  if (!(await continueWalletButton.isVisible().catch(() => false))) {
    await continueWalletButton.waitFor({ state: "visible", timeout: AXIS_LOGIN_PAGE_READY_TIMEOUT_MS }).catch(() => {});
  }
  walletLog(profileLabel, `Axis login page opened, current URL: ${page.url()}`);
}

async function waitForAxisConnectedWalletBeforeLogin(
  page,
  targetUrl,
  profileLabel,
  timeoutMs = 10_000,
  loginAttempts = 2,
) {
  for (let attempt = 0; attempt <= loginAttempts; attempt += 1) {
    if (await isAxisContinueWithWalletVisible(page)) {
      walletLog(profileLabel, "Continue with Wallet is already visible, skipping further hub reloads");
      return {
        connected: false,
        continueVisible: true,
      };
    }

    if (await waitForAxisConnectedWallet(page, profileLabel, timeoutMs)) {
      return {
        connected: true,
        continueVisible: false,
      };
    }

    if (await isAxisContinueWithWalletVisible(page)) {
      walletLog(profileLabel, "Continue with Wallet became visible after wallet wait, skipping further hub reloads");
      return {
        connected: false,
        continueVisible: true,
      };
    }

    if (attempt >= loginAttempts) {
      break;
    }

    await openAxisLoginPage(
      page,
      targetUrl,
      profileLabel,
      `waiting for Axis connected wallet retry ${attempt + 1}/${loginAttempts}`,
    );
  }

  return {
    connected: false,
    continueVisible: await isAxisContinueWithWalletVisible(page),
  };
}

async function ensureAxisLoginPage(page, targetUrl, profileLabel) {
  const continueWalletButton = getAxisContinueWithWalletButton(page);
  if (await continueWalletButton.isVisible().catch(() => false)) {
    walletLog(profileLabel, "Axis login page is already visible");
    return;
  }

  const homeUrl = resolveAxisHomeUrl(targetUrl);
  walletLog(profileLabel, `opening Axis home page before login: ${homeUrl}`);
  await page.goto(homeUrl, {
    timeout: 60_000,
    waitUntil: "domcontentloaded",
  });
  await shortPause(2_000);

  if (await continueWalletButton.isVisible().catch(() => false)) {
    walletLog(profileLabel, "Axis login page is already visible on home route");
    return;
  }

  const loginButton = await findVisibleLocator(buildTextLocators(page, ["Log in", "Login"]));
  if (loginButton) {
    walletLog(profileLabel, "opening Axis login page from home route");
    await clickLocator(loginButton, "Axis log in button", profileLabel);

    if (await continueWalletButton.isVisible().catch(() => false)) {
      walletLog(profileLabel, "Axis login page opened after clicking home Log in");
      return;
    }
  }

  const loginUrl = resolveAxisLoginUrl(targetUrl);
  walletLog(profileLabel, `navigating directly to Axis login page: ${loginUrl}`);
  await openAxisLoginPage(page, targetUrl, profileLabel, "direct navigation fallback");
  await continueWalletButton.waitFor({ state: "visible", timeout: 30_000 });
  walletLog(profileLabel, "Axis login page ready after direct navigation");
}

// ═══════════════════════════════════════════════════════════════════
//  Axis wallet chooser
// ═══════════════════════════════════════════════════════════════════

async function getAxisWalletChooserState(page) {
  const providerLocator = await findVisibleLocator([
    ...getAxisLastUsedWalletProviderLocators(page),
    ...getAxisOkxWalletProviderLocators(page),
    page.locator("button").filter({ hasText: /Other wallets/i }).first(),
  ]);

  const dialogLocator = await findVisibleLocator(getAxisWalletDialogLocators(page));
  const domState = await page.evaluate(() => {
    const dialog = document.querySelector("#privy-dialog");
    const modal = document.querySelector("#privy-modal-content");
    const backdrop = document.querySelector("#privy-dialog-backdrop");
    const modalText = modal?.innerText?.trim() ?? "";
    const portalText = document.querySelector("#headlessui-portal-root")?.innerText?.trim() ?? "";
    const modalHeight = modal ? getComputedStyle(modal).height : "missing";
    const hasProviderText = /(OKX Wallet|Other wallets|MetaMask|Coinbase Wallet|Last used)/i.test(
      `${modalText}\n${portalText}`,
    );

    return {
      dialogInDom: Boolean(dialog),
      backdropInDom: Boolean(backdrop),
      modalText,
      portalText,
      modalHeight,
      hasProviderText,
      emptyDialog: Boolean(dialog) && !hasProviderText && (!modalText || modalHeight === "0px"),
    };
  }).catch(() => ({
    dialogInDom: false,
    backdropInDom: false,
    modalText: "",
    portalText: "",
    modalHeight: "missing",
    hasProviderText: false,
    emptyDialog: false,
  }));

  return {
    providerVisible: Boolean(providerLocator),
    dialogVisible: Boolean(dialogLocator),
    chooserReady: Boolean(providerLocator) || domState.hasProviderText,
    dialogInDom: domState.dialogInDom,
    backdropInDom: domState.backdropInDom,
    modalText: domState.modalText,
    portalText: domState.portalText,
    modalHeight: domState.modalHeight,
    emptyDialog: domState.emptyDialog,
  };
}

async function waitForAxisWalletChooserReady(page, timeoutMs, profileLabel) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;

  while (Date.now() < deadline) {
    const state = await getAxisWalletChooserState(page);
    lastState = state;

    if (state.chooserReady) {
      walletLog(
        profileLabel,
        `Axis wallet chooser ready (providerVisible=${state.providerVisible}, modalHeight=${state.modalHeight})`,
      );
      return state;
    }

    if (state.emptyDialog) {
      walletLog(profileLabel, "Axis wallet chooser opened but modal content is empty");
    }

    await delay(500);
  }

  throw new Error(
    `Axis wallet chooser not ready within ${timeoutMs}ms. Last state: ${JSON.stringify({
      providerVisible: lastState?.providerVisible ?? false,
      dialogVisible: lastState?.dialogVisible ?? false,
      dialogInDom: lastState?.dialogInDom ?? false,
      modalHeight: lastState?.modalHeight ?? "missing",
      emptyDialog: lastState?.emptyDialog ?? false,
      portalText: (lastState?.portalText ?? "").slice(0, 120),
    })}`,
  );
}

async function dismissAxisWalletDialogIfPresent(page, profileLabel) {
  const state = await getAxisWalletChooserState(page);
  if (!state.dialogInDom && !state.dialogVisible) {
    return false;
  }

  walletLog(profileLabel, "dismissing Axis wallet dialog");
  await page.keyboard.press("Escape").catch(() => {});
  await shortPause(1_000);

  const stillOpen = await getAxisWalletChooserState(page);
  if (!stillOpen.dialogInDom && !stillOpen.dialogVisible) {
    return true;
  }

  const backdrop = page.locator("#privy-dialog-backdrop").first();
  if (await backdrop.isVisible().catch(() => false)) {
    await backdrop.click({ force: true }).catch(() => {});
    await shortPause(1_000);
  }

  return true;
}

async function openAxisWalletChooserWithReloads(
  page,
  targetUrl,
  profileLabel,
  chooserTimeoutMs = AXIS_WALLET_CHOOSER_TIMEOUT_MS,
  reloadAttempts = AXIS_WALLET_CHOOSER_RELOAD_ATTEMPTS,
) {
  let lastError;
  const totalAttempts = reloadAttempts + 1;

  for (let attempt = 0; attempt <= reloadAttempts; attempt += 1) {
    await ensureAxisLoginPage(page, targetUrl, profileLabel);
    await clickByText(page, ["Continue with Wallet"], "Continue with Wallet button", 30_000, profileLabel);

    try {
      await waitForAxisWalletChooserReady(page, chooserTimeoutMs, profileLabel);
      walletLog(profileLabel, `Axis wallet chooser visible on attempt ${attempt + 1}`);
      return;
    } catch (error) {
      lastError = error;

      const chooserState = await getAxisWalletChooserState(page);
      if (chooserState.emptyDialog || chooserState.dialogInDom || chooserState.dialogVisible) {
        walletLog(
          profileLabel,
          `Axis wallet chooser is not usable after Continue with Wallet on attempt ${attempt + 1}; trying same-page recovery`,
        );
        await dismissAxisWalletDialogIfPresent(page, profileLabel);

        try {
          await clickByText(
            page,
            ["Continue with Wallet"],
            "Continue with Wallet button recovery",
            15_000,
            profileLabel,
          );
          await waitForAxisWalletChooserReady(page, chooserTimeoutMs, profileLabel);
          walletLog(profileLabel, `Axis wallet chooser visible after same-page recovery on attempt ${attempt + 1}`);
          return;
        } catch (recoveryError) {
          lastError = recoveryError;
        }
      }

      if (attempt >= reloadAttempts) {
        break;
      }

      walletLog(
        profileLabel,
        `Axis wallet chooser did not appear after Continue with Wallet on attempt ${attempt + 1}/${totalAttempts}; opening login page and retrying`,
      );
      await openAxisLoginPage(
        page,
        targetUrl,
        profileLabel,
        `Continue with Wallet chooser retry ${attempt + 1}/${totalAttempts}`,
      );
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

// ═══════════════════════════════════════════════════════════════════
//  OKX action locators and state
// ═══════════════════════════════════════════════════════════════════

function getOkxActionLocators(page, label) {
  return [
    page.locator(`button[data-testid="okd-button"]:has-text("${label}")`).first(),
    page.locator(`text=${label}`).first(),
  ];
}

function getOkxSignatureStageLocators(page) {
  return [
    page.locator('text=/^Signature request$/i').first(),
    page.locator('text=/^Sign message$/i').first(),
    page.locator('text=/request to sign/i').first(),
  ];
}

async function getOkxVisibleActions(page) {
  const connectLocator = await findVisibleLocator(getOkxActionLocators(page, "Connect"));
  const confirmLocator = await findVisibleLocator(getOkxActionLocators(page, "Confirm"));
  const connectedLocator = await findVisibleLocator([page.locator("text=Connected").first()]);
  const signatureRequestLocator = await findVisibleLocator(getOkxSignatureStageLocators(page));

  return {
    connectLocator,
    confirmLocator,
    connectedLocator,
    signatureRequestLocator,
    connectVisible: Boolean(connectLocator),
    confirmVisible: Boolean(confirmLocator),
    connectedVisible: Boolean(connectedLocator),
    signatureRequestVisible: Boolean(signatureRequestLocator),
  };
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

// ═══════════════════════════════════════════════════════════════════
//  OKX wallet unlock
// ═══════════════════════════════════════════════════════════════════

async function ensureOkxUnlocked(context, options, profileLabel) {
  const walletPage = await context.newPage();
  const homeUrl = getOkxExtensionHomeUrl(options);

  walletLog(profileLabel, `opening OKX extension home (${options.okxExtensionId})`);
  await walletPage.goto(homeUrl, {
    timeout: 60_000,
    waitUntil: "domcontentloaded",
  });

  await shortPause();

  const accountReadyLocator = walletPage.locator("text=Account 01").first();

  await dismissOkxCancelIfPresent(walletPage, profileLabel, "before unlock check");

  // Check if already unlocked — search main frame + iframes
  let alreadyUnlocked = await accountReadyLocator.isVisible().catch(() => false);
  if (!alreadyUnlocked) {
    for (const frame of walletPage.frames()) {
      if (frame === walletPage.mainFrame()) continue;
      try {
        if (await frame.locator("text=Account 01").first().isVisible().catch(() => false)) {
          alreadyUnlocked = true;
          break;
        }
      } catch { /* skip */ }
    }
  }
  if (alreadyUnlocked) {
    walletLog(profileLabel, "OKX already unlocked");
    return walletPage;
  }

  walletLog(profileLabel, "waiting for OKX password input (main frame + iframes)");
  let passwordInput = null;
  const passwordSelectors = [
    'input[data-testid="okd-input"][type="password"]',
    'input[type="password"]',
    'input[placeholder*="password" i]',
  ];
  const passwordDeadline = Date.now() + 30_000;
  while (Date.now() < passwordDeadline) {
    // Search main frame
    for (const selector of passwordSelectors) {
      const locator = walletPage.locator(selector).first();
      if (await locator.isVisible().catch(() => false)) {
        passwordInput = locator;
        break;
      }
    }
    if (passwordInput) break;

    // Search inside all iframes
    const iframes = walletPage.frames();
    for (const frame of iframes) {
      if (frame === walletPage.mainFrame()) continue;
      for (const selector of passwordSelectors) {
        try {
          const locator = frame.locator(selector).first();
          if (await locator.isVisible().catch(() => false)) {
            passwordInput = locator;
            walletLog(profileLabel, `found OKX password input in iframe: ${frame.url()}`);
            break;
          }
        } catch {
          // Frame may have been detached, skip.
        }
      }
      if (passwordInput) break;
    }
    if (passwordInput) break;

    // Also try frameLocator approach for nested iframes
    try {
      const iframeCount = await walletPage.locator("iframe").count();
      for (let i = 0; i < iframeCount; i++) {
        const fl = walletPage.frameLocator("iframe").nth(i);
        for (const selector of passwordSelectors) {
          const locator = fl.locator(selector).first();
          try {
            if (await locator.isVisible({ timeout: 500 }).catch(() => false)) {
              passwordInput = locator;
              walletLog(profileLabel, `found OKX password input via frameLocator(iframe)[${i}]`);
              break;
            }
          } catch {
            // Skip inaccessible frames.
          }
        }
        if (passwordInput) break;
      }
    } catch {
      // frameLocator scan failed, continue polling.
    }
    if (passwordInput) break;

    await delay(500);
  }
  if (!passwordInput) {
    throw new Error("OKX password input not found within 30s (searched main frame + iframes).");
  }
  const password = await getOkxPassword(options);
  await passwordInput.click();
  await passwordInput.press("Control+a");
  await passwordInput.type(password, { delay: 50 });
  walletLog(profileLabel, `entered OKX password ${maskValue(password)}`);
  await shortPause();

  // Click "Unlock" — search main frame + iframes
  walletLog(profileLabel, "looking for OKX Unlock button (main frame + iframes)");
  let unlockClicked = false;
  const unlockDeadline = Date.now() + 30_000;
  while (Date.now() < unlockDeadline && !unlockClicked) {
    // Main frame
    for (const label of ["Unlock"]) {
      const btn = walletPage.locator(`text=${label}`).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        unlockClicked = true;
        break;
      }
    }
    if (unlockClicked) break;

    // Child frames
    for (const frame of walletPage.frames()) {
      if (frame === walletPage.mainFrame()) continue;
      try {
        const btn = frame.locator("text=Unlock").first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          walletLog(profileLabel, `clicked Unlock in iframe: ${frame.url()}`);
          unlockClicked = true;
          break;
        }
      } catch {
        // Frame detached, skip.
      }
    }
    if (unlockClicked) break;

    // frameLocator approach
    try {
      const iframeCount = await walletPage.locator("iframe").count();
      for (let i = 0; i < iframeCount; i++) {
        const btn = walletPage.frameLocator("iframe").nth(i).locator("text=Unlock").first();
        try {
          if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
            await btn.click();
            walletLog(profileLabel, `clicked Unlock via frameLocator(iframe)[${i}]`);
            unlockClicked = true;
            break;
          }
        } catch { /* skip */ }
      }
    } catch { /* skip */ }
    if (unlockClicked) break;

    await delay(500);
  }
  if (!unlockClicked) {
    throw new Error("OKX Unlock button not found within 30s (searched main frame + iframes).");
  }
  await shortPause(2_000);
  await dismissOkxCancelIfPresent(walletPage, profileLabel, "after unlock");

  // Wait for "Account 01" — search main frame + iframes
  walletLog(profileLabel, "waiting for Account 01 after unlock (main frame + iframes)");
  const accountDeadline = Date.now() + 30_000;
  let accountFound = false;
  while (Date.now() < accountDeadline) {
    if (await accountReadyLocator.isVisible().catch(() => false)) {
      accountFound = true;
      break;
    }
    for (const frame of walletPage.frames()) {
      if (frame === walletPage.mainFrame()) continue;
      try {
        if (await frame.locator("text=Account 01").first().isVisible().catch(() => false)) {
          accountFound = true;
          break;
        }
      } catch { /* skip */ }
    }
    if (accountFound) break;
    await delay(500);
  }
  if (!accountFound) {
    throw new Error("OKX Account 01 not visible within 30s after unlock (searched main frame + iframes).");
  }
  walletLog(profileLabel, "OKX wallet unlocked and Account 01 is visible");

  return walletPage;
}

async function prepareOkxWalletBeforeAxis(context, options, profileLabel) {
  await withWalletFlowLock(profileLabel, async () => {
    const walletPage = await ensureOkxUnlocked(context, options, profileLabel);
    if (walletPage && !walletPage.isClosed()) {
      log(`[${profileLabel}] wallet unlocked, closing extension home tab before opening Axis`);
      await walletPage.close().catch(() => {});
    }
  });
}

// ═══════════════════════════════════════════════════════════════════
//  OKX page discovery
// ═══════════════════════════════════════════════════════════════════

function findLatestOkxPage(context, options) {
  const okxExtensionOrigin = getOkxExtensionOrigin(options);
  const okxPages = context.pages().filter((currentPage) => currentPage.url().startsWith(okxExtensionOrigin));
  return okxPages.at(-1) ?? null;
}

async function waitForOkxActionPage(context, fallbackPage, options, timeoutMs = 30_000, profileLabel = "wallet") {
  const deadline = Date.now() + timeoutMs;
  let seenUrls = new Set();

  while (Date.now() < deadline) {
    const candidate = findLatestOkxPage(context, options) ?? fallbackPage;
    if (candidate) {
      seenUrls.add(candidate.url());
      walletLog(profileLabel, `inspecting OKX page: ${candidate.url() || "about:blank"}`);
      const visibleActions = await getOkxVisibleActions(candidate);

      if (visibleActions.connectVisible) {
        walletLog(profileLabel, "OKX action page shows Connect");
      }
      if (visibleActions.confirmVisible) {
        walletLog(profileLabel, "OKX action page shows Confirm");
      }
      if (visibleActions.connectedVisible) {
        walletLog(profileLabel, "OKX action page shows Connected");
      }
      if (visibleActions.signatureRequestVisible) {
        walletLog(profileLabel, "OKX action page shows Signature request");
      }

      if (
        visibleActions.connectVisible
        || visibleActions.confirmVisible
        || visibleActions.connectedVisible
        || visibleActions.signatureRequestVisible
      ) {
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

// ═══════════════════════════════════════════════════════════════════
//  OKX stage inspection
// ═══════════════════════════════════════════════════════════════════

async function inspectOkxStage(context, fallbackPage, options, profileLabel) {
  const candidate = findLatestOkxPage(context, options) ?? fallbackPage;
  if (!candidate || await isPageClosed(candidate)) {
    return {
      page: null,
      url: "none",
      connectVisible: false,
      confirmVisible: false,
      connectedVisible: false,
      signatureRequestVisible: false,
    };
  }

  const url = candidate.url() || "about:blank";
  const visibleActions = await getOkxVisibleActions(candidate);
  const connectVisible = visibleActions.connectVisible;
  const confirmVisible = visibleActions.confirmVisible;
  const connectedVisible = visibleActions.connectedVisible;
  const signatureRequestVisible = visibleActions.signatureRequestVisible;

  walletLog(
    profileLabel,
    `OKX stage url=${url} connect=${connectVisible} confirm=${confirmVisible} connected=${connectedVisible} signature=${signatureRequestVisible}`,
  );

  return {
    page: candidate,
    url,
    connectVisible,
    confirmVisible,
    connectedVisible,
    signatureRequestVisible,
  };
}

async function waitForOkxStage(context, fallbackPage, options, profileLabel, timeoutMs, predicate, description) {
  const deadline = Date.now() + timeoutMs;
  let lastStage = null;

  while (Date.now() < deadline) {
    const stage = await inspectOkxStage(context, fallbackPage, options, profileLabel);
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
      signatureRequestVisible: lastStage.signatureRequestVisible,
    }) : "none"}`,
  );
}

async function waitForOptionalOkxStage(
  context,
  fallbackPage,
  options,
  profileLabel,
  description,
  timeoutMs = OKX_FOLLOW_UP_STAGE_TIMEOUT_MS,
) {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt += 1;
    walletLog(profileLabel, `${description}: follow-up check ${attempt}`);
    const stage = await inspectOkxStage(context, fallbackPage, options, profileLabel);
    if (stage.connectedVisible || stage.connectVisible || stage.confirmVisible || stage.signatureRequestVisible) {
      walletLog(profileLabel, `detected optional ${description}`);
      return stage;
    }

    await delay(1_500);
  }

  walletLog(profileLabel, `no optional ${description} detected within ${timeoutMs}ms`);
  return null;
}

// ═══════════════════════════════════════════════════════════════════
//  OKX action execution
// ═══════════════════════════════════════════════════════════════════

async function runOkxActionRound(context, currentPage, options, profileLabel, roundNumber) {
  const safePage = currentPage ?? findLatestOkxPage(context, options);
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

  if (visibleActions.signatureRequestVisible) {
    walletLog(profileLabel, `action round ${roundNumber}: signature request visible, waiting for Confirm button`);
    const confirmStage = await waitForOkxStage(
      context,
      safePage,
      options,
      profileLabel,
      OKX_SIGNATURE_CONFIRM_TIMEOUT_MS,
      (stage) => stage.connectedVisible || stage.confirmVisible,
      "OKX signature confirm button",
    );

    const confirmedPage = confirmStage.page ?? safePage;
    const refreshedActions = await getOkxVisibleActions(confirmedPage);

    if (refreshedActions.connectedVisible) {
      walletLog(profileLabel, `action round ${roundNumber}: signature request already completed`);
      return {
        page: confirmedPage,
        actionTaken: false,
        connectedVisible: true,
      };
    }

    if (refreshedActions.confirmVisible && refreshedActions.confirmLocator) {
      await clickLocator(refreshedActions.confirmLocator, `OKX confirm button (round ${roundNumber})`, profileLabel);
      await shortPause(2_000);
      return {
        page: confirmedPage,
        actionTaken: true,
        connectedVisible: false,
      };
    }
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

// ═══════════════════════════════════════════════════════════════════
//  Axis wallet provider selection
// ═══════════════════════════════════════════════════════════════════

async function clickAxisWalletProviderAndDetectResult(
  page,
  context,
  options,
  targetUrl,
  providerLocator,
  providerDescription,
  profileLabel,
  detectionTimeoutMs = OKX_PROVIDER_RESULT_TIMEOUT_MS,
) {
  let popupPage = null;
  let loginScreenObserved = false;
  const popupWaiter = context.waitForEvent("page", { timeout: detectionTimeoutMs })
    .then((newPage) => {
      popupPage = newPage;
      return newPage;
    })
    .catch(() => null);

  await clickLocator(providerLocator, providerDescription, profileLabel);

  const deadline = Date.now() + detectionTimeoutMs;
  while (Date.now() < deadline) {
    if (popupPage && !(await isPageClosed(popupPage))) {
      try {
        await popupPage.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
      } catch {
        // Best effort only.
      }

      walletLog(profileLabel, `detected popup page after ${providerDescription}: ${popupPage.url() || "about:blank"}`);
      return {
        actionPage: popupPage,
        axisConnected: false,
        cookiesReady: null,
      };
    }

    const okxPage = findLatestOkxPage(context, options);
    if (okxPage && !(await isPageClosed(okxPage))) {
      const okxUrl = okxPage.url() || "about:blank";
      const visibleActions = await getOkxVisibleActions(okxPage);
      if (
        okxUrl !== "about:blank"
        || visibleActions.connectVisible
        || visibleActions.confirmVisible
        || visibleActions.connectedVisible
        || visibleActions.signatureRequestVisible
      ) {
        walletLog(profileLabel, `detected existing OKX page after ${providerDescription}: ${okxUrl}`);
        await popupWaiter;
        return {
          actionPage: okxPage,
          axisConnected: false,
          cookiesReady: null,
        };
      }
    }

    const immediateCookies = await tryGetRequiredCookies(context, targetUrl);
    if (immediateCookies) {
      walletLog(profileLabel, `${providerDescription} produced auth cookies without opening an OKX popup`);
      await popupWaiter;
      return {
        actionPage: null,
        axisConnected: false,
        cookiesReady: immediateCookies,
      };
    }

    const connectedWallet = await findVisibleLocator(getAxisConnectedWalletLocators(page));
    if (connectedWallet) {
      walletLog(profileLabel, `${providerDescription} connected the wallet without requiring an OKX popup`);
      await popupWaiter;
      return {
        actionPage: null,
        axisConnected: true,
        cookiesReady: null,
      };
    }

    const chooserVisible = Boolean(await findVisibleLocator(getAxisWalletChooserLocators(page)));
    if (!chooserVisible) {
      const continueWalletVisible = await page.locator("button").filter({ hasText: /Continue with Wallet/i }).first()
        .isVisible()
        .catch(() => false);
      const loginVisible = Boolean(await findVisibleLocator(buildTextLocators(page, ["Log in", "Login"])));

      if ((continueWalletVisible || loginVisible) && !loginScreenObserved) {
        loginScreenObserved = true;
        walletLog(
          profileLabel,
          `${providerDescription} returned Axis to the login screen; waiting a bit longer for delayed OKX popup`,
        );
      }
    }

    await delay(500);
  }

  await popupWaiter;
  walletLog(profileLabel, `no OKX action detected after clicking ${providerDescription}`);
  return {
    actionPage: null,
    axisConnected: false,
    cookiesReady: null,
  };
}

async function clickAxisPreferredWalletProvider(page, context, options, profileLabel) {
  const hasDetectedResult = (result) => Boolean(result.actionPage || result.cookiesReady || result.axisConnected);

  await waitForAnyLocator(
    [
      ...getAxisLastUsedWalletProviderLocators(page),
      ...getAxisOkxWalletProviderLocators(page),
    ],
    30_000,
    "Axis wallet provider",
  );

  let providerLocator = await findVisibleLocator(getAxisLastUsedWalletProviderLocators(page));
  if (providerLocator) {
    const lastUsedResult = await clickAxisWalletProviderAndDetectResult(
      page,
      context,
      options,
      options.targetUrl,
      providerLocator,
      "Axis Last used wallet provider",
      profileLabel,
    );

    if (hasDetectedResult(lastUsedResult)) {
      return lastUsedResult;
    }

    walletLog(
      profileLabel,
      `Last used did not open OKX, reopening chooser and falling back to explicit OKX Wallet retries (up to ${MAX_AXIS_OKX_PROVIDER_ATTEMPTS} attempts)`,
    );
    await dismissAxisWalletDialogIfPresent(page, profileLabel);
    await openAxisWalletChooserWithReloads(
      page,
      options.targetUrl,
      profileLabel,
      15_000,
      AXIS_WALLET_CHOOSER_RELOAD_ATTEMPTS,
    );
  } else {
    walletLog(profileLabel, "Last used wallet provider not visible, falling back to OKX Wallet row");
  }

  for (let attempt = 1; attempt <= MAX_AXIS_OKX_PROVIDER_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      walletLog(
        profileLabel,
        `reopening chooser before explicit OKX Wallet retry ${attempt}/${MAX_AXIS_OKX_PROVIDER_ATTEMPTS}`,
      );
      await dismissAxisWalletDialogIfPresent(page, profileLabel);
      await openAxisWalletChooserWithReloads(
        page,
        options.targetUrl,
        profileLabel,
        15_000,
        AXIS_WALLET_CHOOSER_RELOAD_ATTEMPTS,
      );
    }

    providerLocator = await waitForAnyLocator(
      getAxisOkxWalletProviderLocators(page),
      30_000,
      `OKX Wallet provider retry ${attempt}/${MAX_AXIS_OKX_PROVIDER_ATTEMPTS}`,
    );

    const okxResult = await clickAxisWalletProviderAndDetectResult(
      page,
      context,
      options,
      options.targetUrl,
      providerLocator,
      `Axis OKX Wallet provider retry ${attempt}/${MAX_AXIS_OKX_PROVIDER_ATTEMPTS}`,
      profileLabel,
    );

    if (hasDetectedResult(okxResult)) {
      return okxResult;
    }

    if (attempt < MAX_AXIS_OKX_PROVIDER_ATTEMPTS) {
      walletLog(
        profileLabel,
        `explicit OKX Wallet retry ${attempt}/${MAX_AXIS_OKX_PROVIDER_ATTEMPTS} did not open OKX or produce cookies`,
      );
    }
  }

  throw new Error(
    `Axis wallet provider click did not open OKX or produce auth cookies after ${MAX_AXIS_OKX_PROVIDER_ATTEMPTS} explicit OKX Wallet attempts`,
  );
}

// ═══════════════════════════════════════════════════════════════════
//  Axis wallet disconnect
// ═══════════════════════════════════════════════════════════════════

async function waitForAxisDisconnectedWallet(page, profileLabel, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;

  walletLog(profileLabel, `waiting up to ${timeoutMs}ms for Axis wallet to disconnect`);

  while (Date.now() < deadline) {
    const loginButton = await findVisibleLocator(buildTextLocators(page, ["Log in", "Login"]));
    const continueWalletButton = await findVisibleLocator(buildTextLocators(page, ["Continue with Wallet"]));

    if (loginButton || continueWalletButton || !(await hasAxisConnectedWallet(page, profileLabel))) {
      walletLog(profileLabel, "Axis wallet is no longer shown as connected");
      return true;
    }

    await delay(1_000);
  }

  walletLog(profileLabel, "Axis wallet still appears connected after disconnect wait");
  return false;
}

async function disconnectWalletOnAxis(page, profileLabel) {
  walletLog(profileLabel, "starting Axis wallet disconnect flow");
  await page.bringToFront().catch(() => {});
  await shortPause();
  walletLog(profileLabel, `Axis page URL before disconnect: ${page.url()}`);

  const connected = await waitForAxisConnectedWalletWithReloads(page, profileLabel);
  if (!connected) {
    walletLog(profileLabel, "Axis wallet is already disconnected");
    return {
      disconnected: false,
      reason: "already-disconnected",
    };
  }

  const disconnectLocator = await openAxisWalletMenu(page, profileLabel);
  await clickLocator(disconnectLocator, "Axis wallet disconnect button", profileLabel);

  if (await waitForAxisDisconnectedWallet(page, profileLabel)) {
    walletLog(profileLabel, "Axis wallet disconnected successfully");
    return {
      disconnected: true,
      reason: "disconnected",
    };
  }

  await reloadPage(page, profileLabel, "after Axis wallet disconnect");

  if (await waitForAxisDisconnectedWallet(page, profileLabel)) {
    walletLog(profileLabel, "Axis wallet disconnected successfully after reload");
    return {
      disconnected: true,
      reason: "disconnected-after-reload",
    };
  }

  throw new Error("Axis wallet disconnect was clicked but the page still appears connected");
}

// ═══════════════════════════════════════════════════════════════════
//  Axis session recovery
// ═══════════════════════════════════════════════════════════════════

async function recoverAxisSessionFromConnectedWallet(page, context, options, profileLabel) {
  walletLog(profileLabel, "connected wallet is visible but required auth cookies are incomplete, starting logout recovery");
  await logAuthDiagnostics(
    context,
    page,
    options.targetUrl,
    profileLabel,
    "connected wallet visible without a full auth-cookie set; starting logout recovery",
  );

  try {
    const disconnectResult = await disconnectWalletOnAxis(page, profileLabel);
    walletLog(profileLabel, `logout recovery disconnect result: ${disconnectResult.reason}`);
  } catch (error) {
    walletLog(
      profileLabel,
      `logout recovery disconnect warning: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const clearResult = await clearRequiredCookiesFromCurrentSession(context, options.targetUrl, profileLabel);
  walletLog(
    profileLabel,
    `logout recovery cleared Axis auth cookies: ${clearResult.clearedNames.join(", ") || "none"}`,
  );

  await ensureAxisLoginPage(page, options.targetUrl, profileLabel);
}

// ═══════════════════════════════════════════════════════════════════
//  Wallet flow lock
// ═══════════════════════════════════════════════════════════════════

async function withWalletFlowLock(profileLabel, action) {
  walletLog(profileLabel, "waiting for wallet flow lock");
  const previousTail = WALLET_FLOW_LOCK.tail;
  let releaseLock = () => {};
  WALLET_FLOW_LOCK.tail = new Promise((resolve) => {
    releaseLock = resolve;
  });

  await previousTail.catch(() => {});
  walletLog(profileLabel, "wallet flow lock acquired");

  try {
    return await action();
  } finally {
    walletLog(profileLabel, "wallet flow lock released");
    releaseLock();
  }
}

// ═══════════════════════════════════════════════════════════════════
//  Main login orchestration
// ═══════════════════════════════════════════════════════════════════

async function connectWalletOnAxis(page, context, walletPage, options, profileLabel, forceLogin = false) {
  walletLog(profileLabel, "starting Axis wallet login flow");

  walletLog(profileLabel, "bringing Axis tab to front");
  await page.bringToFront();
  await shortPause();
  walletLog(profileLabel, `Axis page URL before login: ${page.url()}`);

  if (forceLogin) {
    walletLog(profileLabel, "forcing Axis login flow after logout recovery");
    await ensureAxisLoginPage(page, options.targetUrl, profileLabel);
  } else {
    const axisState = await waitForAxisConnectedWalletBeforeLogin(page, options.targetUrl, profileLabel);
    if (axisState.connected) {
      walletLog(profileLabel, "Axis already shows connected wallet button, skipping login flow");
      return;
    }
  }

  let providerResult = null;
  let lastPrePopupError = null;

  for (let attempt = 1; attempt <= MAX_AXIS_CONNECT_FLOW_ATTEMPTS; attempt += 1) {
    try {
      await openAxisWalletChooserWithReloads(page, options.targetUrl, profileLabel);
      await shortPause(2_000);

      providerResult = await clickAxisPreferredWalletProvider(page, context, options, profileLabel);
      await shortPause(2_000);
      lastPrePopupError = null;
      break;
    } catch (error) {
      lastPrePopupError = error;
      if (attempt >= MAX_AXIS_CONNECT_FLOW_ATTEMPTS) {
        throw error;
      }

      const message = error instanceof Error ? error.message : String(error);
      walletLog(
        profileLabel,
        `Axis connect flow attempt ${attempt}/${MAX_AXIS_CONNECT_FLOW_ATTEMPTS} failed before OKX action stage: ${message}`,
      );
      await dismissAxisWalletDialogIfPresent(page, profileLabel).catch(() => false);
      await openAxisLoginPage(
        page,
        options.targetUrl,
        profileLabel,
        `Axis connect flow retry ${attempt + 1}/${MAX_AXIS_CONNECT_FLOW_ATTEMPTS}`,
      );
    }
  }

  if (!providerResult) {
    throw lastPrePopupError instanceof Error ? lastPrePopupError : new Error(String(lastPrePopupError));
  }

  if (providerResult.cookiesReady) {
    walletLog(profileLabel, "wallet provider selection produced auth cookies immediately");
    return;
  }

  if (providerResult.axisConnected) {
    walletLog(profileLabel, "wallet provider selection connected the wallet without requiring an OKX action popup");
    return;
  }

  const popupPage = providerResult.actionPage;
  const preferredActionPage = popupPage ?? walletPage ?? findLatestOkxPage(context, options);
  if (preferredActionPage) {
    walletLog(profileLabel, "bringing OKX action page to front");
    await preferredActionPage.bringToFront().catch(() => {});
    await shortPause();
  }
  walletLog(profileLabel, "waiting for OKX action page after choosing provider");
  const actionPage = await waitForOkxActionPage(
    context,
    preferredActionPage,
    options,
    OKX_ACTION_PAGE_TIMEOUT_MS,
    profileLabel,
  );
  await actionPage.bringToFront().catch(() => {});
  await shortPause();

  if (popupPage && walletPage && walletPage !== popupPage && !walletPage.isClosed()) {
    walletLog(profileLabel, "closing OKX extension home tab and keeping popup page");
    await walletPage.close().catch(() => {});
  }

  let finalActionPage = actionPage;

  for (let round = 1; round <= MAX_OKX_ACTION_ROUNDS; round += 1) {
    const roundResult = await runOkxActionRound(context, finalActionPage, options, profileLabel, round);
    finalActionPage = roundResult.page ?? finalActionPage;

    if (roundResult.connectedVisible) {
      walletLog(profileLabel, `action round ${round}: connected, stopping popup actions`);
      break;
    }

    if (!roundResult.actionTaken) {
      walletLog(profileLabel, `action round ${round}: no action taken, continue to cookie check`);
      break;
    }

    if (round === MAX_OKX_ACTION_ROUNDS) {
      walletLog(profileLabel, "completed maximum popup action rounds, continue to cookie check");
      break;
    }

    walletLog(profileLabel, "waiting for a possible follow-up OKX popup/action");
    const followUpStage = await waitForOptionalOkxStage(
      context,
      finalActionPage,
      options,
      profileLabel,
      "follow-up OKX action stage",
    );

    if (!followUpStage) {
      walletLog(profileLabel, "no follow-up popup detected, continue to cookie check");
      break;
    }

    finalActionPage = followUpStage.page ?? finalActionPage;
  }

  await shortPause(OKX_POST_ACTION_SETTLE_MS);

  if (!options.keepOpen && finalActionPage && !(await isPageClosed(finalActionPage))) {
    await finalActionPage.close().catch(() => {});
  }
}

async function runAxisWalletConnectFlow(page, context, options, profileLabel, forceLogin = false) {
  log(`[${profileLabel}] starting wallet connect flow`);
  await withWalletFlowLock(profileLabel, async () => {
    const walletPage = await ensureOkxUnlocked(context, options, profileLabel);
    if (walletPage && !walletPage.isClosed()) {
      log(`[${profileLabel}] wallet unlocked, closing extension home tab before Axis login`);
      await walletPage.close().catch(() => {});
    }
    log(`[${profileLabel}] wallet unlocked, returning to Axis tab`);
    await page.bringToFront();
    await shortPause();
    await connectWalletOnAxis(page, context, null, options, profileLabel, forceLogin);
  });
  log(`[${profileLabel}] wallet connect flow completed`);
}

async function getCookieResultWithWalletFlow(context, page, options, profileLabel) {
  const immediateCookies = await tryGetRequiredCookies(context, options.targetUrl);
  if (immediateCookies) {
    log(`[${profileLabel}] required auth cookies already present; OKX does not need to be opened`);
    return immediateCookies;
  }

  const axisState = await waitForAxisConnectedWalletBeforeLogin(
    page,
    options.targetUrl,
    profileLabel,
  );

  if (axisState.connected) {
    log(
      `[${profileLabel}] Axis shows a connected wallet but auth cookies are incomplete; running logout recovery`,
    );
    await recoverAxisSessionFromConnectedWallet(page, context, options, profileLabel);
    await runAxisWalletConnectFlow(page, context, options, profileLabel, true);
  } else {
    await runAxisWalletConnectFlow(page, context, options, profileLabel);
  }

  return waitForCookiesWithReloads(
    context,
    page,
    options.targetUrl,
    options.timeoutMs,
    profileLabel,
  );
}

// ═══════════════════════════════════════════════════════════════════
//  Exports
// ═══════════════════════════════════════════════════════════════════

export {
  // Configuration
  configureLogger,

  // Constants
  AXIS_WALLET_ADDRESS_PATTERN,
  DEFAULT_OKX_EXTENSION_ID,

  // Utilities
  delay,
  shortPause,

  // GPM API
  fetchJson,
  assertGpmApiReady,
  listProfiles,
  startProfile,
  closeProfile,

  // Browser
  normalizeRemoteDebuggingAddress,
  connectToBrowser,
  getOrCreatePage,

  // OKX configuration
  normalizeOkxExtensionId,
  promptSecret,
  ensureOkxUnlocked,
  prepareOkxWalletBeforeAxis,

  // Axis wallet state
  hasAxisConnectedWallet,
  waitForAxisConnectedWallet,
  waitForAxisConnectedWalletWithReloads,

  // Axis deposit modal
  openAxisWalletMenu,
  openAxisDepositModal,

  // Locator helpers
  findVisibleLocator,
  waitForAnyLocator,

  // Main login orchestration
  runAxisWalletConnectFlow,
  getCookieResultWithWalletFlow,
};
