import { homedir } from 'os';
import { join } from 'path';

export function expandHome(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (typeof filePath !== 'string' || filePath.length === 0) return filePath;
  if (filePath === '~') return home;
  if (filePath.startsWith('~/') || (platform === 'win32' && filePath.startsWith('~\\'))) {
    return join(home, filePath.slice(2));
  }
  return filePath;
}
