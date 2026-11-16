import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Refresh the package-owned hook files even when repair keeps an existing cache. */
export function refreshHookArtifacts(sourcePluginRoot: string, installedPluginRoot: string): void {
  for (const file of [
    'hooks.json',
    'hooks/hooks.json',
    'hooks/codex-hooks.json',
    'scripts/hook-runner.cjs',
    'scripts/windows-hook-launcher.cjs',
    'scripts/qoder-hook-launcher.cjs',
  ]) {
    const target = join(installedPluginRoot, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(sourcePluginRoot, file), target);
  }
}
