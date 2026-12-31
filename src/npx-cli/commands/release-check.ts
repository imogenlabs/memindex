import { compareReleaseVersions } from '../../shared/version-order.js';

export type ReleaseCheck =
  | { state: 'behind'; installed: string; latest: string }
  | { state: 'current'; installed: string; latest: string }
  | { state: 'unknown'; installed: string };

const RELEASE_URL = 'https://registry.npmjs.org/memindex/latest';
export const RELEASE_CHECK_TIMEOUT_MS = 3_000;

async function fetchLatestVersion(timeoutMs: number): Promise<string> {
  const response = await fetch(RELEASE_URL, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`registry answered ${response.status}`);
  const body = await response.json() as { version?: unknown };
  if (typeof body.version !== 'string') throw new Error('registry answer has no version');
  return body.version;
}

/** Compares the installed MemIndex with the latest npm release. A lookup that fails or is slow is 'unknown'. */
export async function checkLatestRelease(
  installed: string,
  fetchLatest: (timeoutMs: number) => Promise<string> = fetchLatestVersion,
  timeoutMs: number = RELEASE_CHECK_TIMEOUT_MS,
): Promise<ReleaseCheck> {
  if (compareReleaseVersions(installed, installed) === null) return { state: 'unknown', installed };
  let latest: string;
  try {
    latest = await Promise.race([
      fetchLatest(timeoutMs),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), timeoutMs).unref?.()),
    ]);
  } catch {
    return { state: 'unknown', installed };
  }
  const order = compareReleaseVersions(installed, latest);
  if (order === null) return { state: 'unknown', installed };
  return order < 0 ? { state: 'behind', installed, latest } : { state: 'current', installed, latest };
}

/** The line status prints, or null when there is nothing to say. */
export function describeReleaseCheck(check: ReleaseCheck): string | null {
  if (check.state === 'behind') return `MemIndex ${check.latest} is out; this computer has ${check.installed}. Update with: npx memindex@latest update`;
  if (check.state === 'unknown') return 'Could not check for a newer MemIndex release.';
  return null;
}
