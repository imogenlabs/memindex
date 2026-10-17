import { homedir } from 'os';
import { join } from 'path';

/**
 * Where the memory plugin MemIndex grew from (claude-mem) keeps its data. No
 * SQLite here: the npx installer, which runs under Node, reads this too.
 */
export const OLD_PLUGIN_DB_FILENAME = 'claude-mem.db';

export function defaultOldPluginDataDir(): string {
  return join(homedir(), '.claude-mem');
}
