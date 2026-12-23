import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

function checkDependencies(
  pluginRoot: string,
  fs: typeof import('node:fs'),
  path: typeof import('node:path'),
  createRequire: typeof import('node:module').createRequire,
  includeOptional = false,
): string[] {
  function realpathOrSelf(candidatePath: string): string {
    try {
      return fs.realpathSync(candidatePath);
    } catch {
      return candidatePath;
    }
  }

  function isInsideDir(candidatePath: string, dirPath: string): boolean {
    const rel = path.relative(dirPath, candidatePath);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  let declared: string[];
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
    declared = Object.keys({ ...manifest?.dependencies, ...manifest?.optionalDependencies })
      .filter(dep => includeOptional || !Object.prototype.hasOwnProperty.call(manifest?.optionalDependencies ?? {}, dep));
  } catch {
    return [];
  }
  if (declared.length === 0) return [];

  const nodeModulesPath = path.join(pluginRoot, 'node_modules');
  const missing = declared.filter(dep => !fs.existsSync(path.join(nodeModulesPath, ...dep.split('/'), 'package.json')));

  // Reject partial JS packages and ancestor fallbacks. Compare real paths
  // on both sides for Bun's linked store. Bin-only and grammar packages
  // do not necessarily expose a JS entry point.
  const requireFromPlugin = createRequire(path.join(nodeModulesPath, 'noop.js'));
  for (const specifier of ['zod/v3', 'zod/v4', 'zod/v4-mini', 'sharp', 'better-auth', '@better-auth/api-key', 'shell-quote']) {
    const name = specifier.startsWith('zod/') ? 'zod' : specifier;
    if (!declared.includes(name) || missing.includes(name)) continue;
    const packageDir = realpathOrSelf(path.join(nodeModulesPath, ...name.split('/')));
    try {
      const resolved = requireFromPlugin.resolve(specifier, { paths: [nodeModulesPath] });
      if (!isInsideDir(realpathOrSelf(resolved), packageDir)) missing.push(specifier);
    } catch {
      missing.push(specifier);
    }
  }
  return missing;
}

export function findMissingPluginDependencies(
  pluginRoot: string,
  { includeOptional = false }: { includeOptional?: boolean } = {},
): string[] {
  return checkDependencies(pluginRoot, fs, path, createRequire, includeOptional);
}
