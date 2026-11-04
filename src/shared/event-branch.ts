import { branchAtTime, currentBranch } from './git-branch.js';
import { loadFromFileOnce } from './hook-settings.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from './paths.js';

export function branchMemoryEnabled(): boolean {
  return loadFromFileOnce().MEMINDEX_BRANCH_MEMORY_ENABLED !== 'false';
}

/** Branch names go to MemIndex hosting only while this is on (the default). Local memory is unaffected. */
export function sendBranchToHosting(settings: { MEMINDEX_BRANCH_MEMORY_ENABLED?: string; MEMINDEX_SEND_BRANCH_TO_HOSTING?: string } = loadFromFileOnce()): boolean {
  return settings.MEMINDEX_BRANCH_MEMORY_ENABLED !== 'false' && settings.MEMINDEX_SEND_BRANCH_TO_HOSTING !== 'false';
}

export function hookEventBranch(cwd: string | undefined): { branch?: string } {
  if (!sendBranchToHosting()) return {};
  const branch = currentBranch(cwd);
  return branch ? { branch } : {};
}

const SETTING_TTL_MS = 5_000;
let workerSetting: { at: number; enabled: boolean } | null = null;

export function workerBranchMemoryEnabled(now: number = Date.now()): boolean {
  if (workerSetting && now - workerSetting.at < SETTING_TTL_MS) return workerSetting.enabled;
  const configured = process.env.MEMINDEX_BRANCH_MEMORY_ENABLED
    ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false).MEMINDEX_BRANCH_MEMORY_ENABLED;
  workerSetting = { at: now, enabled: configured !== 'false' };
  return workerSetting.enabled;
}

export function noteBranchFor(cwd: string | null | undefined): string | null {
  return workerBranchMemoryEnabled() ? currentBranch(cwd) : null;
}

export async function noteBranchAt(cwd: string | null | undefined, epochMs: number): Promise<string | null> {
  return workerBranchMemoryEnabled() ? branchAtTime(cwd, epochMs) : null;
}
