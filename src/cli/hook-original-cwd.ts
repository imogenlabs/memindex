import { logger } from '../utils/logger.js';

export const HOOK_ORIGINAL_CWD_ENV = 'MEMINDEX_HOOK_ORIGINAL_CWD';

export function restoreHookOriginalCwd(
  env: NodeJS.ProcessEnv = process.env,
  changeDirectory: (directory: string) => void = (directory) => process.chdir(directory),
): void {
  const originalCwd = env[HOOK_ORIGINAL_CWD_ENV];
  delete env[HOOK_ORIGINAL_CWD_ENV];
  if (!originalCwd) return;
  try {
    changeDirectory(originalCwd);
  } catch (error: unknown) {
    logger.warn('HOOK', `Could not return to the hook launch directory ${originalCwd}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
