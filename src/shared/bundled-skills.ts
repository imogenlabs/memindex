import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from './paths.js';
import { writeJsonFileAtomic } from './atomic-json.js';
import { removeTree } from './safe-remove.js';

const MANIFEST = '.memindex-bundled-skills.json';

export function disabledBundledSkills(raw?: string): Set<string> {
  const value = raw ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }).MEMINDEX_SKILLS_DISABLED;
  return new Set(String(value ?? '').split(',').map(name => name.trim()).filter(validName));
}

function validName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name);
}

function readManifest(root: string): Record<string, string> {
  try {
    const value = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([name, hash]) =>
        validName(name) && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) as Record<string, string>;
    }
  } catch { }
  return {};
}

function assertDirectory(path: string): void {
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Expected a real directory: ${path}`);
}

function digestTree(root: string): string {
  const hash = createHash('sha256');
  function visit(path: string): void {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`Bundled skill contains a symbolic link: ${path}`);
    hash.update(JSON.stringify([relative(root, path), stat.isDirectory() ? 'directory' : 'file']));
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name));
    } else {
      const content = readFileSync(path);
      hash.update(String(content.length) + ':');
      hash.update(content);
    }
  }
  visit(root);
  return hash.digest('hex');
}

function syncSkillsDirectory(source: string, destination: string, disabled: Set<string>): void {
  assertDirectory(destination);
  mkdirSync(destination, { recursive: true });
  const previous = readManifest(destination);
  // A marketplace may already exclude a skill. Carry its ownership record to integrations.
  const bundled = readManifest(source);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    if (entry.isDirectory() && existsSync(join(from, 'SKILL.md'))) {
      bundled[entry.name] = digestTree(from);
    } else if (entry.name !== MANIFEST && !entry.isSymbolicLink()) {
      cpSync(from, join(destination, entry.name), { recursive: true, force: true });
    }
  }
  for (const [name, bundledHash] of Object.entries(bundled)) {
    const from = join(source, name);
    const to = join(destination, name);
    if (disabled.has(name)) {
      if (existsSync(to)) {
        const installedHash = digestTree(to);
        if (installedHash !== bundledHash && installedHash !== previous[name]) {
          throw new Error(`Skill ${name} differs from the bundled copy; move your modified skill before disabling it.`);
        }
        removeTree(to, destination);
      }
    } else if (existsSync(from)) {
      assertDirectory(to);
      // Replace our own unmodified copy whole, so files a new version dropped do not linger
      // and the manifest hash keeps matching what is installed. A modified copy is overlaid.
      if (existsSync(to) && previous[name] && digestTree(to) === previous[name]) removeTree(to, destination);
      cpSync(from, to, { recursive: true, force: true });
    }
  }
  writeJsonFileAtomic(join(destination, MANIFEST), bundled);
}

/** Reapply the saved choice without removing skills the package does not own. */
export function syncBundledSkills(source: string, destination: string, raw?: string): void {
  const disabled = disabledBundledSkills(raw);
  function visit(from: string, to: string): void {
    assertDirectory(to);
    if (basename(from) === 'skills') {
      syncSkillsDirectory(from, to, disabled);
      return;
    }
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') {
        visit(join(from, entry.name), join(to, entry.name));
      }
    }
  }
  visit(source, destination);
}

/** Copy package assets, letting the skill synchronizer handle skill directories. */
export function copyBundledFiles(source: string, destination: string, raw?: string): void {
  assertDirectory(destination);
  if (basename(source) !== 'skills') {
    cpSync(source, destination, {
      recursive: true, force: true,
      filter: path => !relative(source, path).split(sep).includes('skills'),
    });
  }
  syncBundledSkills(source, destination, raw);
}
