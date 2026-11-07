import { existsSync, mkdirSync, unlinkSync } from 'fs';
import path from 'path';
import { readJsonFileWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { copilotHooksPath } from '../../shared/copilot-paths.js';
import { getBunAbsolutePath, getWorkerServiceAbsolutePath, PLUGIN_NOT_INSTALLED_HINT } from './install-paths.js';

const TIMEOUT_SEC = 120;
const EVENTS: Record<string, string> = {
  sessionStart: 'context',
  userPromptSubmitted: 'session-init',
  postToolUse: 'observation',
  postToolUseFailure: 'observation',
  agentStop: 'summarize',
  sessionEnd: 'session-end',
};

interface HookEntry { type: 'command'; bash: string; powershell: string; env?: Record<string, string>; timeoutSec: number }
export interface CopilotHooksFile { version: 1; hooks: Record<string, HookEntry[]> }

const bashQuote = (value: string): string =>
  /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : "'" + value.replace(/'/g, `'"'"'`) + "'";
const powershellQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

export function buildCopilotHooks(bunPath: string, workerPath: string): CopilotHooksFile {
  const env = process.env.MEMINDEX_DATA_DIR ? { MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR } : undefined;
  const hooks = Object.fromEntries(Object.entries(EVENTS).map(([event, internal]) => {
    const argv = [bunPath, workerPath, 'hook', 'copilot-cli', internal];
    const entry: HookEntry = {
      type: 'command',
      bash: argv.map(bashQuote).join(' '),
      powershell: '& ' + argv.map(powershellQuote).join(' '),
      ...(env ? { env } : {}),
      timeoutSec: TIMEOUT_SEC,
    };
    return [event, [entry]];
  }));
  return { version: 1, hooks };
}

function ownedFile(): CopilotHooksFile {
  const worker = getWorkerServiceAbsolutePath();
  if (!worker) throw new Error(`Could not find installed worker-service.cjs. ${PLUGIN_NOT_INSTALLED_HINT}`);
  return buildCopilotHooks(getBunAbsolutePath(), worker);
}

function isMemindexFile(config: unknown): boolean {
  const hooks = (config as { hooks?: Record<string, Array<{ bash?: unknown }>> } | null)?.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  const entries = Object.values(hooks).flat();
  return entries.length > 0 && entries.every(entry => typeof entry?.bash === 'string' && entry.bash.includes(' hook copilot-cli '));
}

function readExisting(): unknown | undefined {
  if (!existsSync(copilotHooksPath())) return undefined;
  try { return readJsonFileWithBom(copilotHooksPath()); }
  catch { throw new Error(`Corrupt JSON in ${copilotHooksPath()}; refusing to overwrite it`); }
}

export function installCopilotCliHooks(): number {
  try {
    const existing = readExisting();
    if (existing !== undefined && !isMemindexFile(existing)) {
      throw new Error(`${copilotHooksPath()} exists and is not a MemIndex hooks file; refusing to overwrite it`);
    }
    mkdirSync(path.dirname(copilotHooksPath()), { recursive: true });
    writeJsonFileAtomic(copilotHooksPath(), ownedFile());
    console.log(`  Installed Copilot CLI hooks in ${copilotHooksPath()}`);
    return 0;
  } catch (error) {
    console.error(`Failed to install Copilot CLI hooks: ${(error as Error).message}`);
    return 1;
  }
}

export function uninstallCopilotCliHooks(): number {
  try {
    const existing = readExisting();
    if (existing === undefined) return 0;
    if (!isMemindexFile(existing)) {
      console.error(`${copilotHooksPath()} is not a MemIndex hooks file; leaving it alone`);
      return 1;
    }
    unlinkSync(copilotHooksPath());
    console.log(`  Removed Copilot CLI hooks from ${copilotHooksPath()}`);
    return 0;
  } catch (error) {
    console.error(`Failed to uninstall Copilot CLI hooks: ${(error as Error).message}`);
    return 1;
  }
}

export function checkCopilotCliHooksStatus(): number {
  try {
    const existing = readExisting();
    const installed = existing !== undefined && JSON.stringify(existing) === JSON.stringify(ownedFile());
    console.log(`  Copilot CLI hooks: ${installed ? 'installed' : 'not installed'} (${copilotHooksPath()})`);
    return installed ? 0 : 1;
  } catch (error) {
    console.error(`Failed to inspect Copilot CLI hooks: ${(error as Error).message}`);
    return 1;
  }
}

export async function handleCopilotCliCommand(subcommand: string | undefined, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install': return installCopilotCliHooks();
    case 'uninstall': return uninstallCopilotCliHooks();
    case 'status': return checkCopilotCliHooksStatus();
    default:
      console.error('Usage: memindex copilot-cli <install|uninstall|status>');
      return 1;
  }
}
