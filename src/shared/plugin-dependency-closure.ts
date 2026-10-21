import { existsSync, readFileSync, realpathSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';

const ZOD_REQUIRED_SUBPATHS = ['zod/v3', 'zod/v4', 'zod/v4-mini'] as const;

function realpathOrSelf(candidatePath: string): string {
  try {
    return realpathSync(candidatePath);
  } catch {
    return candidatePath;
  }
}

function isInsideDir(candidatePath: string, dirPath: string): boolean {
  const rel = path.relative(dirPath, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function findMissingPluginDependencies(pluginRoot: string): string[] {
  let declared: string[];
  try {
    const manifest = JSON.parse(readFileSync(path.join(pluginRoot, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string> };
    declared = Object.keys(manifest?.dependencies ?? {});
  } catch {
    return [];
  }
  if (declared.length === 0) return [];

  const nodeModulesPath = path.join(pluginRoot, 'node_modules');
  const missing = declared.filter(dep => !existsSync(path.join(nodeModulesPath, ...dep.split('/'), 'package.json')));

  if (declared.includes('zod') && !missing.includes('zod')) {
    const requireFromPlugin = createRequire(path.join(nodeModulesPath, 'noop.js'));
    const zodDir = realpathOrSelf(path.join(nodeModulesPath, 'zod'));
    for (const subpath of ZOD_REQUIRED_SUBPATHS) {
      try {
        const resolved = requireFromPlugin.resolve(subpath, { paths: [nodeModulesPath] });
        if (!isInsideDir(realpathOrSelf(resolved), zodDir)) missing.push(subpath);
      } catch {
        missing.push(subpath);
      }
    }
  }
  return missing;
}
