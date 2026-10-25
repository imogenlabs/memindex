import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { readJsonFileWithBom } from './atomic-json.js';
import { withLegacySettingKeys } from './env-compat.js';
import { expandHome } from './expand-home.js';
import { settingsTarget } from './settings-document.js';

export function resolveDataDirFrom(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  if (env.MEMINDEX_DATA_DIR) {
    return expandHome(env.MEMINDEX_DATA_DIR, process.platform, home);
  }

  const defaultDataDir = join(home, '.memindex');
  const settingsPath = join(defaultDataDir, 'settings.json');
  try {
    if (existsSync(settingsPath)) {
      const raw = readJsonFileWithBom<unknown>(settingsPath);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaultDataDir;
      const settings = withLegacySettingKeys(settingsTarget(raw as Record<string, unknown>));
      if (typeof settings.MEMINDEX_DATA_DIR === 'string' && settings.MEMINDEX_DATA_DIR) {
        return expandHome(settings.MEMINDEX_DATA_DIR, process.platform, home);
      }
    }
  } catch {
  }

  return defaultDataDir;
}
