
import { basename } from 'path';
import { expandHome } from '../shared/expand-home.js';
import { logger } from './logger.js';

function normalizeDirectoryPath(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (/^[a-z]:\/+$/i.test(normalized)) return normalized.slice(0, 3);
  return normalized.replace(/\/+$/, '') || (normalized.startsWith('/') ? '/' : normalized);
}

function globToRegex(pattern: string): RegExp {
  let expanded = expandHome(pattern.replace(/\\/g, '/'));

  expanded = expanded.replace(/\\/g, '/');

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
function matchesGlobPattern(rawPattern: string, normalizedPath: string, pathBasename: string): boolean {
  const pattern = normalizeDirectoryPath(rawPattern);
  const regex = globToRegex(pattern);
  if (regex.test(normalizedPath) || regex.test(pathBasename)) return true;
  if (pattern.replace(/\\/g, '/').endsWith('/**')) {
    return globToRegex(pattern.slice(0, -3)).test(normalizedPath.replace(/\/+$/, ''));
  }
  return false;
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
