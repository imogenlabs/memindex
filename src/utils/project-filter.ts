
import { realpathSync } from 'fs';
import { basename, isAbsolute } from 'path';
import { expandHome } from '../shared/expand-home.js';
import { logger } from './logger.js';

function normalizeDirectoryPath(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (/^[a-z]:\/+$/i.test(normalized)) return normalized.slice(0, 3);
  return normalized.replace(/\/+$/, '') || (normalized.startsWith('/') ? '/' : normalized);
}

function expandPattern(pattern: string): string {
  return expandHome(pattern.replace(/\\/g, '/')).replace(/\\/g, '/');
}

function realpathOrSelf(path: string): string {
  try {
    // Windows returns backslashes; patterns and paths are compared with forward slashes.
    return realpathSync(path).replace(/\\/g, '/');
  } catch {
    return path;
  }
}

/**
 * Resolve symlinks in the literal directory prefix of a pattern. On macOS
 * `/tmp` is a symlink to `/private/tmp`, so a `/tmp/*` exclusion must also
 * match the resolved `/private/tmp/<dir>` paths the hooks receive. Only
 * complete path segments before the first wildcard are resolved; the glob
 * itself keeps its meaning. A folder name that holds a `*` or `?` would turn
 * into a wildcard here and match unrelated folders, so that target is not used.
 */
function resolvePatternSymlinks(pattern: string): string {
  const wildcardIndex = pattern.search(/[*?]/);
  const prefixEnd = wildcardIndex === -1 ? pattern.length : Math.max(0, pattern.lastIndexOf('/', wildcardIndex));
  const prefix = pattern.slice(0, prefixEnd);
  if (!isAbsolute(prefix)) return pattern;
  const resolvedPrefix = realpathOrSelf(prefix);
  if (/[*?]/.test(resolvedPrefix)) return pattern;
  const suffix = pattern.slice(prefixEnd);
  return resolvedPrefix.endsWith('/') && suffix.startsWith('/')
    ? `${resolvedPrefix}${suffix.slice(1)}`
    : `${resolvedPrefix}${suffix}`;
}

function globToRegex(pattern: string): RegExp {
  const expanded = expandPattern(pattern);

  let regex = expanded.replace(/[.+^${}()|[\]\\]/g, '\\$&');

  regex = regex
    // A complete **/ directory segment also matches no directory. Keep its
    // slash until after tokenization so consecutive globstars are recognized.
    .replace(/(^|\/)\*\*(?=\/)/g, '$1<<<GLOBSTAR_DIR>>>')
    .replace(/\*\*/g, '<<<GLOBSTAR>>>')  
    .replace(/\*/g, '[^/]*')              
    .replace(/\?/g, '[^/]')               
    .replace(/<<<GLOBSTAR>>>/g, '.*')
    .replace(/<<<GLOBSTAR_DIR>>>\//g, '(?:.*/)?');

  // Directory names may contain line terminators, which globstars must also match.
  return new RegExp(`^${regex}$`, 'su');
}

/**
 * `dir/**` means "everything under dir" and users also expect it to cover `dir`
 * itself, but the regex needs a character after `dir/`. Match the pattern with
 * its trailing `/**` removed against the path as well.
 */
function matchesPattern(pattern: string, normalizedPath: string, pathBasename: string): boolean {
  const regex = globToRegex(pattern);
  if (regex.test(normalizedPath) || regex.test(pathBasename)) return true;
  if (pattern.replace(/\\/g, '/').endsWith('/**')) {
    return globToRegex(pattern.slice(0, -3)).test(normalizedPath.replace(/\/+$/, ''));
  }
  return false;
}

function matchesGlobPattern(rawPattern: string, normalizedPath: string, pathBasename: string): boolean {
  const pattern = normalizeDirectoryPath(rawPattern);
  if (matchesPattern(pattern, normalizedPath, pathBasename)) return true;

  // A path and its realpath name the same checkout. Try the symlink-resolved
  // form of both the pattern and the path too, so `/tmp/*` excludes the
  // `/private/tmp/<dir>` cwd macOS hooks receive.
  const expandedPattern = expandPattern(pattern);
  const symlinkPattern = resolvePatternSymlinks(expandedPattern);
  const symlinkPath = isAbsolute(normalizedPath) ? realpathOrSelf(normalizedPath) : normalizedPath;
  if (symlinkPattern === expandedPattern && symlinkPath === normalizedPath) return false;
  return matchesPattern(symlinkPattern, symlinkPath, basename(symlinkPath));
}

export function matchesAnyGlob(folderPath: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const normalizedPath = normalizeDirectoryPath(folderPath);
  const pathBasename = basename(normalizedPath);
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    try {
      if (matchesGlobPattern(pattern, normalizedPath, pathBasename)) {
        return true;
      }
    } catch (error: unknown) {
      logger.warn('PROJECT_NAME', 'Invalid glob pattern', { pattern, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
  }
  return false;
}

export function isProjectExcluded(projectPath: string, exclusionPatterns: string): boolean {
  if (!exclusionPatterns || !exclusionPatterns.trim()) {
    return false;
  }

  const normalizedProjectPath = normalizeDirectoryPath(projectPath);
  const projectBasename = basename(normalizedProjectPath);

  const patternList = exclusionPatterns
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);

  for (const pattern of patternList) {
    try {
      if (matchesGlobPattern(pattern, normalizedProjectPath, projectBasename)) {
        return true;
      }
    } catch (error: unknown) {
      logger.warn('PROJECT_NAME', 'Invalid exclusion pattern', { pattern, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
  }

  return false;
}
