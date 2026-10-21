export const REFUSED_RETRY_DELAYS_MS: readonly number[] = [500, 1_000, 2_000, 3_000, 4_000];

export async function retryWhileRefused(
  attempt: () => Promise<boolean>,
  delaysMs: readonly number[] = REFUSED_RETRY_DELAYS_MS,
): Promise<void> {
  for (const delayMs of delaysMs) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (!(await attempt())) return;
  }
}
