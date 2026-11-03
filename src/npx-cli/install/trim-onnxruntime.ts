import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { removeTree } from '../../shared/safe-remove.js';

/**
 * onnxruntime-node ships its native engine for every operating system and CPU
 * (bin/napi-v3/<platform>/<arch>), about 175 MB more than any one machine can
 * use. The package offers no way to fetch a single platform, so after the
 * install we delete the folders for the other ones. Search by meaning loads
 * only bin/napi-v3/<process.platform>/<process.arch> of the program that runs
 * the worker.
 *
 * `keepArches` is every CPU architecture a program that may load the engine
 * runs as (the installer's own, and Bun's: Node under Rosetta next to a native
 * Bun differ). `null` means we could not tell, so every architecture of this
 * platform stays.
 *
 * plugin/scripts/version-check.js carries the same logic for the Setup hook,
 * which runs as a standalone script and cannot import this file. Keep them in
 * step; tests/trim-onnxruntime.test.ts runs both against one fixture.
 *
 * Returns the folders removed. Never throws: a tree we cannot trim is only
 * bigger, not broken. If none of this machine's folders exist (an unsupported
 * platform), nothing is removed.
 */
export function trimOnnxruntimeBinaries(
  pluginRoot: string,
  keepArches: string[] | null = [process.arch],
  platform: string = process.platform,
): string[] {
  const removed: string[] = [];
  try {
    const binRoot = join(pluginRoot, 'node_modules', 'onnxruntime-node', 'bin');
    if (!existsSync(binRoot)) return removed;

    const keep = (arch: string): boolean => keepArches === null || keepArches.includes(arch);

    for (const napi of readdirSync(binRoot)) {
      const napiDir = join(binRoot, napi);
      const ownDir = join(napiDir, platform);
      if (!existsSync(ownDir) || !readdirSync(ownDir).some(keep)) continue;

      for (const plat of readdirSync(napiDir)) {
        const platDir = join(napiDir, plat);
        const doomed = plat === platform
          ? readdirSync(platDir).filter(arch => !keep(arch)).map(arch => join(platDir, arch))
          : [platDir];
        for (const target of doomed) {
          removeTree(target, pluginRoot);
          removed.push(target);
        }
      }
    }
  } catch {
    // best effort
  }
  return removed;
}
