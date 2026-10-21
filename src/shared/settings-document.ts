import { existsSync, renameSync } from 'fs';
import { readJsonFileWithBom, writeJsonFileAtomic } from './atomic-json.js';
import { CURRENT_PREFIX, LEGACY_PREFIXES, isMemindexKey } from './env-compat.js';

export type SettingsDocument = Record<string, unknown>;

export type SettingsDocumentResult = {
  status: 'created' | 'updated' | 'unchanged' | 'refused';
  document?: SettingsDocument;
  error?: unknown;
  quarantinedTo?: string;
};

const isRecord = (value: unknown): value is SettingsDocument =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const SETTINGS_FILE_MODE = 0o600;

export function classifySettingsDocument(document: SettingsDocument): 'flat' | 'nested' {
  const env = document.env;
  return isRecord(env) && Object.keys(env).some(isMemindexKey) ? 'nested' : 'flat';
}

export function settingsTarget(document: SettingsDocument): SettingsDocument {
  return classifySettingsDocument(document) === 'nested' ? document.env as SettingsDocument : document;
}

export function withoutStaleRootCopies(document: SettingsDocument): SettingsDocument {
  if (classifySettingsDocument(document) !== 'nested') return document;
  return Object.fromEntries(Object.entries(document).filter(([key]) => !isMemindexKey(key)));
}

function adoptLegacyKeys(target: SettingsDocument): void {
  for (const prefix of LEGACY_PREFIXES) {
    for (const key of Object.keys(target)) {
      if (!key.startsWith(prefix)) continue;
      const current = CURRENT_PREFIX + key.slice(prefix.length);
      if (target[current] === undefined) target[current] = target[key];
      delete target[key];
    }
  }
}

function cloneDocument(document: SettingsDocument): SettingsDocument {
  return JSON.parse(JSON.stringify(document)) as SettingsDocument;
}

function loadDocument(path: string): { exists: boolean; document?: SettingsDocument; error?: unknown } {
  if (!existsSync(path)) return { exists: false };
  try {
    const parsed = readJsonFileWithBom<unknown>(path);
    if (!isRecord(parsed)) return { exists: true, error: new Error('settings.json must contain a JSON object') };
    return { exists: true, document: parsed };
  } catch (error) {
    return { exists: true, error };
  }
}

function unusedQuarantinePath(path: string): string {
  const base = `${path}.corrupt-${Date.now()}`;
  let candidate = base;
  for (let suffix = 1; existsSync(candidate); suffix++) candidate = `${base}-${suffix}`;
  return candidate;
}

export function updateSettingsDocument(
  path: string,
  updates: SettingsDocument,
  seed: object = {},
  mutate?: (target: SettingsDocument) => void,
  options: { quarantineCorrupt?: boolean } = {},
): SettingsDocumentResult {
  let loaded = loadDocument(path);
  let quarantinedTo: string | undefined;
  if (loaded.error) {
    if (!options.quarantineCorrupt) return { status: 'refused', error: loaded.error };
    quarantinedTo = unusedQuarantinePath(path);
    try {
      renameSync(path, quarantinedTo);
    } catch (error) {
      return { status: 'refused', error };
    }
    loaded = { exists: false };
  }
  const cloned = cloneDocument((loaded.document ?? seed) as SettingsDocument);
  if (!isRecord(cloned)) return { status: 'refused', error: new Error('settings seed must be an object') };
  const document = withoutStaleRootCopies(cloned);
  const target = settingsTarget(document);
  adoptLegacyKeys(target);
  Object.assign(target, updates);
  mutate?.(target);
  if (loaded.exists && JSON.stringify(document) === JSON.stringify(loaded.document)) {
    return { status: 'unchanged', document };
  }
  try {
    writeJsonFileAtomic(path, document, { mode: SETTINGS_FILE_MODE });
    return { status: loaded.exists ? 'updated' : 'created', document, quarantinedTo };
  } catch (error) {
    if (quarantinedTo && restoreQuarantined(quarantinedTo, path)) quarantinedTo = undefined;
    return { status: 'refused', document: loaded.document, error, quarantinedTo };
  }
}

function restoreQuarantined(quarantinedTo: string, path: string): boolean {
  if (existsSync(path)) return false;
  try {
    renameSync(quarantinedTo, path);
    return true;
  } catch {
    return false;
  }
}

export function ensureSettingsDocument(path: string, seed: object): SettingsDocumentResult {
  const loaded = loadDocument(path);
  if (loaded.error) return { status: 'refused', error: loaded.error };
  if (loaded.exists) return { status: 'unchanged', document: loaded.document };
  const document = cloneDocument(seed as SettingsDocument);
  try {
    writeJsonFileAtomic(path, document, { mode: SETTINGS_FILE_MODE });
    return { status: 'created', document };
  } catch (error) {
    return { status: 'refused', error };
  }
}
