import path from 'path';
import { homedir } from 'os';

/** Muse's native configuration override is XDG_CONFIG_HOME (a parent directory). */
export function museConfigDir(): string {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'muse');
}

export function museSettingsPath(): string {
  return path.join(museConfigDir(), 'settings.json');
}
