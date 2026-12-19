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

function parts(version: string): number[] | null {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1, 4).map(Number) : null;
}

/** Compares the installed MemIndex with the latest npm release. A lookup that fails or is slow is 'unknown'. */
export async function checkLatestRelease(
  installed: string,
  fetchLatest: (timeoutMs: number) => Promise<string> = fetchLatestVersion,
  timeoutMs: number = RELEASE_CHECK_TIMEOUT_MS,
): Promise<ReleaseCheck> {
  const mine = parts(installed);
  if (!mine) return { state: 'unknown', installed };
  let latest: string;
  try {
    latest = await Promise.race([
      fetchLatest(timeoutMs),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), timeoutMs).unref?.()),
    ]);
  } catch {
    return { state: 'unknown', installed };
  }
  const theirs = parts(latest);
  if (!theirs) return { state: 'unknown', installed };
  for (let i = 0; i < 3; i++) {
    if (theirs[i] !== mine[i]) return theirs[i] > mine[i] ? { state: 'behind', installed, latest } : { state: 'current', installed, latest };
  }
  // 1.8.10-beta.1 comes before 1.8.10, so a pre-release of the latest release is behind it.
  const preRelease = (version: string) => /^v?\d+\.\d+\.\d+-/.test(version.trim());
  if (preRelease(installed) && !preRelease(latest)) return { state: 'behind', installed, latest };
  return { state: 'current', installed, latest };
}

/** The line status prints, or null when there is nothing to say. */
export function describeReleaseCheck(check: ReleaseCheck): string | null {
  if (check.state === 'behind') return `MemIndex ${check.latest} is out; this computer has ${check.installed}. Update with: npx memindex@latest update`;
  if (check.state === 'unknown') return 'Could not check for a newer MemIndex release.';
  return null;
}
