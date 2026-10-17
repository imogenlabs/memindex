import { readFileSync } from 'fs';
import { ImportSourceError, type ImportPayload } from './import-payload.js';
import { jsonStringifyFields, OBSERVATION_JSON_FIELDS, SUMMARY_JSON_FIELDS } from './row-importer.js';

/**
 * The MemIndex export file: JSON Lines, UTF-8, one JSON object per line.
 *
 * Line 1 is the header:
 *   {"format":"memindex-export","version":1,"exported_at":"2026-10-16T12:00:00.000Z"}
 * Every later line is one row:
 *   {"kind":"session","row":{...}}
 * with kind one of session, prompt, observation, summary, and row holding the
 * columns of that table as `memindex import` writes them (the parameters of
 * the matching SessionStore import method). The header may carry more fields;
 * readers ignore them. Rows may come in any order. Blank lines are skipped.
 * facts, concepts, files_read, files_modified and files_edited may be JSON
 * arrays or JSON-encoded strings. Optional fields may be left out: a session
 * then counts as completed and from Claude, and the rest are empty.
 *
 * A reader refuses a file whose header is not this format, and a version newer
 * than the one it knows. Full description: docs/public/usage/import.mdx.
 */
export const EXPORT_FORMAT = 'memindex-export';
export const EXPORT_FORMAT_VERSION = 1;

export type ExportRowKind = 'session' | 'prompt' | 'observation' | 'summary';

export interface ExportHeader {
  format: typeof EXPORT_FORMAT;
  version: number;
  exported_at?: string;
  [key: string]: unknown;
}

const normalizeObservation = jsonStringifyFields(OBSERVATION_JSON_FIELDS);
const normalizeSummary = jsonStringifyFields(SUMMARY_JSON_FIELDS);

// What an optional field means when a row leaves it out. The store binds every
// column it writes, so a missing one would otherwise reach SQLite as nothing.
const SESSION_DEFAULTS = {
  memory_session_id: null, platform_source: 'claude', user_prompt: null, custom_title: null,
  completed_at: null, completed_at_epoch: null, status: 'completed',
};
const PROMPT_DEFAULTS = { platform_source: null };
const OBSERVATION_DEFAULTS = {
  text: null, title: null, subtitle: null, facts: null, narrative: null, concepts: null,
  files_read: null, files_modified: null, prompt_number: null, discovery_tokens: 0, agent_type: null, agent_id: null,
  merged_into_project: null,
};
const SUMMARY_DEFAULTS = {
  request: null, investigated: null, learned: null, completed: null, next_steps: null,
  files_read: null, files_edited: null, notes: null, prompt_number: null, discovery_tokens: 0,
  merged_into_project: null,
};

/** Fill fields the row leaves out (or sets to undefined); a field the row gives, null included, is kept. */
function withDefaults(row: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  const filled = { ...row };
  for (const [key, value] of Object.entries(defaults)) {
    if (filled[key] === undefined) filled[key] = value;
  }
  return filled;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLine(line: string, lineNumber: number): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new ImportSourceError(`Line ${lineNumber} of the export file is not valid JSON, so nothing was imported.`);
  }
}

function checkHeader(header: unknown): number {
  if (!isPlainObject(header) || header.format !== EXPORT_FORMAT) {
    throw new ImportSourceError('That file is not a MemIndex export. Nothing was imported.');
  }
  const version = header.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new ImportSourceError('The export file does not say which format version it uses. Nothing was imported.');
  }
  if (version > EXPORT_FORMAT_VERSION) {
    throw new ImportSourceError(
      `This export was made by a newer MemIndex (export format version ${version}). This MemIndex reads ` +
      `version ${EXPORT_FORMAT_VERSION}. Update MemIndex (npx memindex@latest install), then run the import again. Nothing was imported.`,
    );
  }
  return version;
}

/** Read a whole export file. Any malformed line refuses the file: nothing is imported from half a file. */
export function readExportFile(filePath: string): { payload: ImportPayload; exportVersion: number } {
  const text = readFileSync(filePath, 'utf8').replace(/^﻿/, '');
  const payload: ImportPayload = { sessions: [], prompts: [], observations: [], summaries: [] };
  let exportVersion: number | null = null;

  let lineNumber = 0;
  for (const rawLine of text.split('\n')) {
    lineNumber++;
    const line = rawLine.trim();
    if (line === '') continue;
    const value = parseLine(line, lineNumber);
    if (exportVersion === null) {
      exportVersion = checkHeader(value);
      continue;
    }
    if (!isPlainObject(value) || !isPlainObject(value.row)) {
      throw new ImportSourceError(`Line ${lineNumber} of the export file is not a row, so nothing was imported.`);
    }
    switch (value.kind as ExportRowKind) {
      case 'session': payload.sessions.push(withDefaults(value.row, SESSION_DEFAULTS)); break;
      case 'prompt': payload.prompts.push(withDefaults(value.row, PROMPT_DEFAULTS)); break;
      case 'observation': payload.observations.push(withDefaults(normalizeObservation(value.row) as Record<string, unknown>, OBSERVATION_DEFAULTS)); break;
      case 'summary': payload.summaries.push(withDefaults(normalizeSummary(value.row) as Record<string, unknown>, SUMMARY_DEFAULTS)); break;
      default:
        throw new ImportSourceError(
          `Line ${lineNumber} of the export file holds a kind of row this MemIndex does not know (${JSON.stringify(value.kind)}), ` +
          'so nothing was imported.',
        );
    }
  }

  if (exportVersion === null) {
    throw new ImportSourceError('That file is empty, not a MemIndex export. Nothing was imported.');
  }
  return { payload, exportVersion };
}
