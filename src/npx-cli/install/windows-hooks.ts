import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { transformHooksForWindows } from '../../build/windows-hooks.js';
import { resolveStableWindowsNode } from '../../build/windows-hook-launcher.js';

export function configureWindowsHooks(
  pluginRoot: string,
  platform: NodeJS.Platform = process.platform,
  nodeExecutable: string = process.execPath,
): void {
  if (platform !== 'win32') return;
  const hooksPath = join(pluginRoot, 'hooks/hooks.json');
  const input = JSON.parse(readFileSync(hooksPath, 'utf8'));
  const output = transformHooksForWindows(input, {
    nodeExecutable: resolveStableWindowsNode({ home: homedir(), env: process.env, nodeExecutable }),
    launcherPath: join(pluginRoot, 'scripts/windows-hook-launcher.cjs'),
  });
  writeFileSync(hooksPath, `${JSON.stringify(output, null, 2)}\n`);
}
