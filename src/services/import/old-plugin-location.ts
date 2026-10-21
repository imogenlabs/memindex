import { homedir } from 'os';
import { join } from 'path';

export const OLD_PLUGIN_DB_FILENAME = 'claude-mem.db';

export function defaultOldPluginDataDir(): string {
  return join(homedir(), '.claude-mem');
}
