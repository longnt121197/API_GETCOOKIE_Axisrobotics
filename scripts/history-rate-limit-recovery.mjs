export const HISTORY_RATE_LIMIT_RETRY_COUNT = 5;
export const HISTORY_RATE_LIMIT_WAIT_MIN_MS = 3_000;
export const HISTORY_RATE_LIMIT_WAIT_MAX_MS = 5_000;
export const HISTORY_MISSING_RELOAD_COUNT = 3;
export const HISTORY_MISSING_ATTEMPT_TIMEOUT_MS = 20_000;

export function getHistoryRateLimitWaitMs(random = Math.random) {
  const normalizedRandom = Math.min(1, Math.max(0, Number(random()) || 0));
  return Math.min(
    HISTORY_RATE_LIMIT_WAIT_MAX_MS,
    Math.floor(
      HISTORY_RATE_LIMIT_WAIT_MIN_MS
        + normalizedRandom * (HISTORY_RATE_LIMIT_WAIT_MAX_MS - HISTORY_RATE_LIMIT_WAIT_MIN_MS + 1),
    ),
  );
}

export async function recoverHistoryRateLimit({
  attemptHistory,
  switchToPoints,
  reloadPage,
  wait,
  retryCount = HISTORY_RATE_LIMIT_RETRY_COUNT,
  getWaitMs = getHistoryRateLimitWaitMs,
  onRetry = () => {},
}) {
  let outcome = await attemptHistory();
  if (!outcome.rateLimited) {
    return {
      ...outcome,
      reloaded: false,
      retries: 0,
    };
  }

  for (let retry = 1; retry <= retryCount; retry += 1) {
    await switchToPoints(retry);
    const waitMs = getWaitMs();
    onRetry({ retry, retryCount, waitMs });
    await wait(waitMs);
    outcome = await attemptHistory();
    if (!outcome.rateLimited) {
      return {
        ...outcome,
        reloaded: false,
        retries: retry,
      };
    }
  }

  await reloadPage();
  outcome = await attemptHistory();
  return {
    ...outcome,
    reloaded: true,
    retries: retryCount,
  };
}

export async function recoverMissingHistory({
  attemptHistory,
  reloadPage,
  isRecoverableError,
  reloadCount = HISTORY_MISSING_RELOAD_COUNT,
  onReload = () => {},
}) {
  let reloads = 0;

  while (true) {
    try {
      return {
        reloads,
        value: await attemptHistory(),
      };
    } catch (error) {
      if (!isRecoverableError(error) || reloads >= reloadCount) {
        throw error;
      }

      reloads += 1;
      onReload({ error, reload: reloads, reloadCount });
      await reloadPage(reloads, error);
    }
  }
}
