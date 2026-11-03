import path from 'path';
import { homedir } from 'os';

/** Copilot CLI's own override for its home folder is COPILOT_HOME. */
export function copilotHomeDir(): string {
  return process.env.COPILOT_HOME || path.join(homedir(), '.copilot');
}

/** One hooks file that MemIndex owns outright; Copilot CLI loads every *.json in this folder. */
export function copilotHooksPath(): string {
  return path.join(copilotHomeDir(), 'hooks', 'memindex.json');
}
