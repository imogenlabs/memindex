import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// This function has no captured values: hook launchers embed the same check before loading a bundle.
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

  if (declared.includes('zod') && !missing.includes('zod')) {
    const requireFromPlugin = createRequire(path.join(nodeModulesPath, 'noop.js'));
    const zodDir = realpathOrSelf(path.join(nodeModulesPath, 'zod'));
    for (const subpath of ['zod/v3', 'zod/v4', 'zod/v4-mini']) {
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

export function findMissingPluginDependencies(
  pluginRoot: string,
  { includeOptional = false }: { includeOptional?: boolean } = {},
): string[] {
  return checkDependencies(pluginRoot, fs, path, createRequire, includeOptional);
}

export function pluginDependencyCheckSource(): string {
  return `((root, includeOptional = false) => (${checkDependencies.toString()})(root, require('fs'), require('path'), require('module').createRequire, includeOptional))`;
}
