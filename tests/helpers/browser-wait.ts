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
