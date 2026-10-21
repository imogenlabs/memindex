import { realpathSync, statSync } from 'node:fs';

export function executableFingerprint(executablePath: string): string {
  try {
    const resolved = realpathSync(executablePath);
    const stat = statSync(resolved);
    return `${resolved}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return executablePath;
  }
}
