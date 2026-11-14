import { createHash } from 'crypto';
import { existsSync } from 'fs';
import { Database } from 'bun:sqlite';
import { DB_PATH, USER_SETTINGS_PATH } from './paths.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { GLOBAL_PROJECT } from './global-project.js';
import { projectReadKeys } from '../services/sqlite/project-read-keys.js';

// Settings that change what the panel says besides the MEMINDEX_CONTEXT_* family.
const OTHER_RENDER_SETTINGS = [
  'MEMINDEX_MODE',
  'MEMINDEX_REINFORCE_ALPHA',
  'MEMINDEX_WORK_STATE_ENABLED',
  'MEMINDEX_WELCOME_HINT_ENABLED',
  'MEMINDEX_BRANCH_MEMORY_ENABLED',
  'MEMINDEX_BRANCH_ACTIVE_DAYS',
];

const PANEL_FORMAT = 'branch-panel-2';

function settingsStamp(): string {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false, { readOnly: true }) as unknown as Record<string, unknown>;
  const relevant = Object.keys(settings)
    .filter(key => key.startsWith('MEMINDEX_CONTEXT_') || OTHER_RENDER_SETTINGS.includes(key))
    .sort()
    .map(key => [key, settings[key]]);
  return JSON.stringify(relevant);
}

// What the panel shows about branches: how many notes carry one, and the pins (count,
// newest id, how many are branch-scoped, and the length of their reasons, which changes
// when a reason is edited in place). Older databases have neither column nor table.
function branchStamp(db: Database, names: string[], marks: string): string {
  try {
    const notes = db.query(
      `SELECT COUNT(branch) AS tagged FROM observations
       WHERE project COLLATE NOCASE IN (${marks}) OR merged_into_project COLLATE NOCASE IN (${marks})`,
    ).get(...names, ...names) as { tagged: number };
    const pins = db.query(
      `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS newest, COUNT(branch) AS scoped, COALESCE(SUM(LENGTH(COALESCE(why, ''))), 0) AS reasons,
              COALESCE(SUM(promoted), 0) AS promoted, COALESCE(SUM(orphaned), 0) AS orphaned
       FROM memory_pins WHERE project COLLATE NOCASE IN (${marks})`,
    ).get(...names) as { n: number; newest: number; scoped: number; reasons: number; promoted: number; orphaned: number };
    const generation = (db.query('SELECT n FROM pin_generation WHERE id = 1').get() as { n: number } | null)?.n ?? 0;
    return `branches:${notes.tagged}:${pins.n}:${pins.newest}:${pins.scoped}:${pins.reasons}:${pins.promoted}:${pins.orphaned}:${generation}`;
  } catch {
    return 'branches:none';
  }
}

// Row count and newest id for the rows the panel reads (the project names the
// renderer expands through projectReadKeys, case ignored, plus anything merged into them), straight from the file, so a note
// written by anything (the worker, a restore, a script) changes the stamp.
// An edit that keeps a note's id and the count is not seen; the worker's own
// writes announce themselves and re-render.
function dataStamp(projects: string[]): string {
  if (!existsSync(DB_PATH)) return 'no-db';
  let db: Database | null = null;
  try {
    db = new Database(DB_PATH, { readonly: true, create: false });
    const names = [...new Set(projectReadKeys(db, [...projects, GLOBAL_PROJECT]).map(project => project.toLowerCase()))].sort();
    const marks = names.map(() => '?').join(',');
    const tables = ['observations', 'session_summaries'].map(table => {
      const row = db!.query(
        `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS newest FROM ${table}
         WHERE project COLLATE NOCASE IN (${marks}) OR merged_into_project COLLATE NOCASE IN (${marks})`,
      ).get(...names, ...names) as { n: number; newest: number };
      return `${table}:${row.n}:${row.newest}`;
    });
    return [...tables, branchStamp(db, names, marks)].join('|');
  } catch {
    return 'unreadable';
  } finally {
    db?.close();
  }
}

/**
 * Fingerprint of everything a rendered SessionStart panel depends on that its
 * cache key does not name: the context settings and the project's stored notes.
 * A cached panel is only served while this still matches what it was rendered from.
 */
export function currentContextFreshness(projects: string[]): string {
  return createHash('sha256').update(`${PANEL_FORMAT}\n${settingsStamp()}\n${dataStamp(projects)}`).digest('hex');
}
