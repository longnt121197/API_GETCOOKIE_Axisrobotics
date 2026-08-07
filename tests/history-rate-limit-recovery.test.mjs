import assert from "node:assert/strict";
import test from "node:test";
import {
  HISTORY_MISSING_RELOAD_COUNT,
  HISTORY_RATE_LIMIT_RETRY_COUNT,
  getHistoryRateLimitWaitMs,
  recoverMissingHistory,
  recoverHistoryRateLimit,
} from "../scripts/history-rate-limit-recovery.mjs";

test("History 429 recovery switches to Points and succeeds before reload", async () => {
  let historyAttempts = 0;
  let pointsClicks = 0;
  let reloads = 0;
  const waits = [];

  const outcome = await recoverHistoryRateLimit({
    attemptHistory: async () => ({
      rateLimited: ++historyAttempts < 3,
      snapshot: historyAttempts >= 3 ? { rows: ["ready"] } : null,
    }),
    switchToPoints: async () => { pointsClicks += 1; },
    reloadPage: async () => { reloads += 1; },
    wait: async (ms) => { waits.push(ms); },
    getWaitMs: () => 4_000,
  });

  assert.equal(historyAttempts, 3);
  assert.equal(pointsClicks, 2);
  assert.equal(reloads, 0);
  assert.deepEqual(waits, [4_000, 4_000]);
  assert.equal(outcome.retries, 2);
  assert.equal(outcome.reloaded, false);
  assert.deepEqual(outcome.snapshot, { rows: ["ready"] });
});

test("History 429 recovery retries five times then reloads once", async () => {
  let historyAttempts = 0;
  let pointsClicks = 0;
  let reloads = 0;

  const outcome = await recoverHistoryRateLimit({
    attemptHistory: async () => ({
      rateLimited: ++historyAttempts <= HISTORY_RATE_LIMIT_RETRY_COUNT + 1,
      snapshot: historyAttempts > HISTORY_RATE_LIMIT_RETRY_COUNT + 1 ? { rows: [] } : null,
    }),
    switchToPoints: async () => { pointsClicks += 1; },
    reloadPage: async () => { reloads += 1; },
    wait: async () => {},
    getWaitMs: () => 3_000,
  });

  assert.equal(historyAttempts, HISTORY_RATE_LIMIT_RETRY_COUNT + 2);
  assert.equal(pointsClicks, HISTORY_RATE_LIMIT_RETRY_COUNT);
  assert.equal(reloads, 1);
  assert.equal(outcome.reloaded, true);
  assert.equal(outcome.rateLimited, false);
});

test("History 429 wait stays between three and five seconds", () => {
  assert.equal(getHistoryRateLimitWaitMs(() => 0), 3_000);
  assert.equal(getHistoryRateLimitWaitMs(() => 1), 5_000);
});

test("missing History reloads until it becomes available", async () => {
  let attempts = 0;
  const reloads = [];
  const missingError = Object.assign(new Error("History missing"), { code: "history_tab_missing" });

  const outcome = await recoverMissingHistory({
    attemptHistory: async () => {
      attempts += 1;
      if (attempts < 3) {
        throw missingError;
      }
      return { rows: ["ready"] };
    },
    reloadPage: async (reload) => { reloads.push(reload); },
    isRecoverableError: (error) => error.code === "history_tab_missing",
  });

  assert.equal(attempts, 3);
  assert.deepEqual(reloads, [1, 2]);
  assert.equal(outcome.reloads, 2);
  assert.deepEqual(outcome.value, { rows: ["ready"] });
});

test("missing History reports the original error after three reloads", async () => {
  let attempts = 0;
  let reloads = 0;
  const missingError = Object.assign(new Error("History table missing"), { code: "history_table_missing" });

  await assert.rejects(
    recoverMissingHistory({
      attemptHistory: async () => {
        attempts += 1;
        throw missingError;
      },
      reloadPage: async () => { reloads += 1; },
      isRecoverableError: (error) => error.code === "history_table_missing",
    }),
    missingError,
  );

  assert.equal(attempts, HISTORY_MISSING_RELOAD_COUNT + 1);
  assert.equal(reloads, HISTORY_MISSING_RELOAD_COUNT);
});

test("missing History does not reload unrelated errors", async () => {
  let reloads = 0;
  const unrelatedError = Object.assign(new Error("GPM failed"), { code: "gpm_start_failed" });

  await assert.rejects(
    recoverMissingHistory({
      attemptHistory: async () => { throw unrelatedError; },
      reloadPage: async () => { reloads += 1; },
      isRecoverableError: (error) => error.code === "history_tab_missing",
    }),
    unrelatedError,
  );

  assert.equal(reloads, 0);
});
