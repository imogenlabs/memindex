/**
 * Waits for a headless Chrome to reach a point in a fixture page.
 *
 * Chrome's cold start is the slowest and least predictable step of the browser
 * tests: well under a second on an idle machine, but past 30 s on a CI runner
 * that is building or testing for other jobs at the same time (AMEM-73). So the
 * wait ends on the real events, never on a short fixed timer:
 * - the page reached the point (`event` settled), or
 * - Chrome exited first, which fails at once with its exit code.
 * The timer is only a hang guard for a browser that neither answers nor exits.
 */
export const CHROME_COLD_START_GUARD_MS = 90_000;

export async function waitForBrowser<T>(
  event: Promise<T>,
  chrome: { exited: Promise<number> },
  what: string,
  guardMs: number = CHROME_COLD_START_GUARD_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const exitedFirst = chrome.exited.then(code => {
    throw new Error(`Chrome exited (code ${code}) before ${what}`);
  });
  // The test kills Chrome once it is done; that later exit must not surface as
  // an unhandled rejection after the race was already won by `event`.
  exitedFirst.catch(() => {});
  try {
    return await Promise.race([
      event,
      exitedFirst,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what}: no answer from Chrome within ${guardMs} ms`)), guardMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
