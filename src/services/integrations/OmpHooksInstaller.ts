import path from 'path';
import { homedir } from 'os';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { writeFileAtomic } from '../../shared/atomic-json.js';
import { logger } from '../../utils/logger.js';
import { MARKETPLACE_ROOT, devSourceFromCwdEnabled } from '../../shared/paths.js';

const OMP_HOOK_FILENAME = 'memindex.ts';

function ompHooksPreDir(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), '.omp', 'agent');
  return path.join(agentDir, 'hooks', 'pre');
}

function ompHookDestination(): string {
  return path.join(ompHooksPreDir(), OMP_HOOK_FILENAME);
}

export function findOmpHookSourcePath(): string | null {
  const roots = [MARKETPLACE_ROOT];
  if (devSourceFromCwdEnabled()) roots.push(process.cwd());
  for (const root of roots) {
    const candidate = path.join(root, 'integrations', 'omp', 'hooks', OMP_HOOK_FILENAME);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function installOmpHooks(): Promise<number> {
  const source = findOmpHookSourcePath();
  if (!source) {
    console.error('Could not find the OMP hook bundle shipped with memindex.');
    console.error('  Expected at: <marketplace>/integrations/omp/hooks/memindex.ts');
    console.error('  Re-run `npx memindex install` to populate the marketplace,');
    console.error('  or set MEMINDEX_DEV_HOOK_SOURCE=1 to resolve from the cwd (dev only).');
    return 1;
  }

  try {
    const destination = ompHookDestination();
    mkdirSync(ompHooksPreDir(), { recursive: true });
    writeFileAtomic(destination, readFileSync(source, 'utf-8'));
    console.log(`  OMP hook installed to: ${destination}`);
    logger.info('OMP', 'Hook installed', { destination });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OMP hook: ${message}`);
    return 1;
  }
}

export function uninstallOmpHooks(): number {
  const destination = ompHookDestination();
  if (!existsSync(destination)) {
    console.log('  OMP hook not installed; nothing to remove.');
    return 0;
  }
  try {
    rmSync(destination, { force: true });
    console.log(`  Removed OMP hook: ${destination}`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to remove OMP hook: ${message}`);
    return 1;
  }
}

export function checkOmpStatus(): number {
  console.log('\nMemIndex OMP Integration Status\n');
  const hooksDir = ompHooksPreDir();
  const destination = ompHookDestination();
  console.log(`Hooks directory: ${hooksDir}`);
  console.log(`  Exists: ${existsSync(hooksDir) ? 'yes' : 'no'}`);
  console.log(`Hook file: ${destination}`);
  console.log(`  Installed: ${existsSync(destination) ? 'yes' : 'no'}`);
  console.log('');
  return 0;
}
