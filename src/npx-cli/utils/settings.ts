import { existsSync, readFileSync } from 'fs';
import { readJsonFileWithBom } from '../../shared/atomic-json.js';
import { withLegacySettingKeys } from '../../shared/env-compat.js';
import { settingsTarget } from '../../shared/settings-document.js';

export function readFlatSettings(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  const raw = readJsonFileWithBom<unknown>(path);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  return withLegacySettingKeys(settingsTarget(record));
}
