import { randomUUID } from 'crypto';
import { Database } from 'bun:sqlite';
import {
  CreateMemoryItemSchema,
  CreateMemorySourceSchema,
  MemoryItemSchema,
  MemorySourceSchema,
  type CreateMemoryItem,
  type CreateMemorySource,
  type MemoryItem,
  type MemoryItemKind,
  type MemorySource,
  type MemorySourceType
} from '../../core/schemas/memory-item.js';
import { ensureServerStorageSchema } from './schema.js';
import { parseJsonArray, parseJsonObject, stringifyJson } from './serde.js';

import { sanitizeSpoolValue } from '../../shared/spool-privacy.js';

/** Sanitize content without rewriting identifiers, categories or omitted PATCH fields. */
export function sanitizeMemoryItemContent<T extends Partial<CreateMemoryItem>>(input: T): T {
  const sanitized = { ...input };
  for (const key of ['title', 'subtitle', 'text', 'narrative', 'facts', 'concepts',
    'filesRead', 'filesModified', 'metadata'] as const) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = sanitizeSpoolValue(input[key]);
    // Nullable titles cannot hold an empty string in the public schema.
    Object.assign(sanitized, { [key]: (key === 'title' || key === 'subtitle') && value === '' ? null : value });
  }
  return sanitized;
}

interface MemoryItemWriteOptions {
  requireSearchableContent?: boolean;
}

export class EmptyMemoryItemContentError extends Error {
  constructor(operation: 'create' | 'update') {
    super(operation === 'create'
      ? 'memory_items requires at least one searchable text field (narrative, text, title, subtitle, facts, or concepts) so the FTS index is populated; refusing to persist an empty record'
      : 'memory_items requires at least one searchable text field; refusing to clear the last searchable field');
    this.name = 'EmptyMemoryItemContentError';
  }
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasSearchableContent(body: {
  title?: string | null;
  subtitle?: string | null;
  text?: string | null;
  narrative?: string | null;
  facts?: string[];
  concepts?: string[];
}): boolean {
  return (
    hasText(body.title) ||
    hasText(body.subtitle) ||
    hasText(body.text) ||
    hasText(body.narrative) ||
    (Array.isArray(body.facts) && body.facts.some(hasText)) ||
    (Array.isArray(body.concepts) && body.concepts.some(hasText))
  );
}

interface MemoryItemRow {
  id: string;
  project_id: string;
  server_session_id: string | null;
  legacy_observation_id: number | null;
  kind: MemoryItemKind;
  type: string;
  title: string | null;
  subtitle: string | null;
  text: string | null;
  narrative: string | null;
  facts: string;
  concepts: string;
  files_read: string;
  files_modified: string;
  metadata: string;
  created_at_epoch: number;
  updated_at_epoch: number;
}

interface MemorySourceRow {
  id: string;
  memory_item_id: string;
  source_type: MemorySourceType;
  legacy_table: string | null;
  legacy_id: number | null;
  source_uri: string | null;
  metadata: string;
  created_at_epoch: number;
}

function mapMemoryItemRow(row: MemoryItemRow): MemoryItem {
  return MemoryItemSchema.parse({
    id: row.id,
    projectId: row.project_id,
    serverSessionId: row.server_session_id,
    legacyObservationId: row.legacy_observation_id,
    kind: row.kind,
    type: row.type,
    title: row.title,
    subtitle: row.subtitle,
    text: row.text,
    narrative: row.narrative,
    facts: parseJsonArray(row.facts),
    concepts: parseJsonArray(row.concepts),
    filesRead: parseJsonArray(row.files_read),
    filesModified: parseJsonArray(row.files_modified),
    metadata: parseJsonObject(row.metadata),
    createdAtEpoch: row.created_at_epoch,
    updatedAtEpoch: row.updated_at_epoch
  });
}

function mapMemorySourceRow(row: MemorySourceRow): MemorySource {
  return MemorySourceSchema.parse({
    id: row.id,
    memoryItemId: row.memory_item_id,
    sourceType: row.source_type,
    legacyTable: row.legacy_table,
    legacyId: row.legacy_id,
    sourceUri: row.source_uri,
    metadata: parseJsonObject(row.metadata),
    createdAtEpoch: row.created_at_epoch
  });
}

const UNSEGMENTED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Bopomofo}]/u;
export const MAX_MEMORY_SEARCH_TERMS = 64;

function searchTokens(query: string): string[] {
  return [...new Set(query.match(/[\p{L}\p{N}\p{S}_][\p{L}\p{N}\p{M}\p{S}_]*/gu) ?? [])];
}

export function isMemorySearchQueryWithinLimit(query: string): boolean {
  return searchTokens(query).length <= MAX_MEMORY_SEARCH_TERMS;
}

function buildSearchQuery(query: string): { words: string; symbols: Array<{ literal: string; expanded: string }>; substrings: Array<{ literal: string; words: string }> } {
  const tokenQuery = (text: string): string => text
    .trim()
    .split(/\s+/)
    .flatMap(token => token.split(/[^\p{L}\p{N}\p{M}_]+/gu))
    .filter(Boolean)
    .map(token => `"${token}"`)
    .join(' ');
  const tokens = searchTokens(query);
  if (tokens.length > MAX_MEMORY_SEARCH_TERMS) {
    throw new RangeError(`Memory search supports at most ${MAX_MEMORY_SEARCH_TERMS} distinct terms`);
  }
  const alternatives = (token: string): string => {
    const forms = [...new Set([token, token.normalize('NFKC')].map(tokenQuery).filter(Boolean))];
    return forms.length > 1
      ? `(${forms.map(text => `(${text})`).join(' OR ')})`
      : forms[0] ?? '';
  };
  const unsegmented = (token: string): boolean =>
    UNSEGMENTED_SCRIPT.test(token) || UNSEGMENTED_SCRIPT.test(token.normalize('NFKC'));
  const words = tokens.filter(token => tokenQuery(token) && !unsegmented(token))
    .map(alternatives).filter(Boolean).join(' AND ');
  const symbols = tokens.filter(token => !tokenQuery(token))
    .map(literal => ({ literal, expanded: tokenQuery(literal.normalize('NFKC')) }))
    .filter(symbol => symbol.expanded);
  return { words, symbols, substrings: tokens.filter(unsegmented)
    .map(literal => ({ literal, words: alternatives(literal) })) };
}

export class MemoryItemsRepository {
  constructor(private db: Database) {
    ensureServerStorageSchema(this.db);
  }

  create(input: CreateMemoryItem, options: MemoryItemWriteOptions = {}): MemoryItem {
    const item = CreateMemoryItemSchema.parse(sanitizeMemoryItemContent(input));
    if (options.requireSearchableContent && !hasSearchableContent(item)) {
      throw new EmptyMemoryItemContentError('create');
    }
    const now = Date.now();
    const id = randomUUID();

    this.db.prepare(`
      INSERT INTO memory_items (
        id, project_id, server_session_id, legacy_observation_id, kind, type,
        title, subtitle, text, narrative, facts, concepts, files_read,
        files_modified, metadata, created_at_epoch, updated_at_epoch
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      item.projectId,
      item.serverSessionId ?? null,
      item.legacyObservationId ?? null,
      item.kind,
      item.type,
      item.title ?? null,
      item.subtitle ?? null,
      item.text ?? null,
      item.narrative ?? null,
      stringifyJson(item.facts ?? []),
      stringifyJson(item.concepts ?? []),
      stringifyJson(item.filesRead ?? []),
      stringifyJson(item.filesModified ?? []),
      stringifyJson(item.metadata),
      now,
      now
    );

    return this.getById(id)!;
  }

  addSource(input: CreateMemorySource): MemorySource {
    const source = CreateMemorySourceSchema.parse(input);
    const now = Date.now();
    const id = randomUUID();

    this.db.prepare(`
      INSERT INTO memory_sources (
        id, memory_item_id, source_type, legacy_table, legacy_id, source_uri,
        metadata, created_at_epoch
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      source.memoryItemId,
      source.sourceType,
      source.legacyTable ?? null,
      source.legacyId ?? null,
      source.sourceUri ?? null,
      stringifyJson(source.metadata),
      now
    );

    return this.getSourceById(id)!;
  }

  getById(id: string): MemoryItem | null {
    const row = this.db.prepare('SELECT * FROM memory_items WHERE id = ?').get(id) as MemoryItemRow | null;
    return row ? mapMemoryItemRow(row) : null;
  }

  update(id: string, input: Partial<CreateMemoryItem>, options: MemoryItemWriteOptions = {}): MemoryItem | null {
    const existing = this.getById(id);
    if (!existing) {
      return null;
    }
    const cleaned = sanitizeMemoryItemContent(input);
    const next = CreateMemoryItemSchema.parse({
      projectId: cleaned.projectId ?? existing.projectId,
      serverSessionId: cleaned.serverSessionId !== undefined ? cleaned.serverSessionId : existing.serverSessionId,
      legacyObservationId: cleaned.legacyObservationId !== undefined ? cleaned.legacyObservationId : existing.legacyObservationId,
      kind: cleaned.kind ?? existing.kind,
      type: cleaned.type ?? existing.type,
      title: cleaned.title !== undefined ? cleaned.title : existing.title,
      subtitle: cleaned.subtitle !== undefined ? cleaned.subtitle : existing.subtitle,
      text: cleaned.text !== undefined ? cleaned.text : existing.text,
      narrative: cleaned.narrative !== undefined ? cleaned.narrative : existing.narrative,
      facts: cleaned.facts ?? existing.facts,
      concepts: cleaned.concepts ?? existing.concepts,
      filesRead: cleaned.filesRead ?? existing.filesRead,
      filesModified: cleaned.filesModified ?? existing.filesModified,
      metadata: cleaned.metadata ?? existing.metadata,
    });
    if (options.requireSearchableContent && hasSearchableContent(existing) && !hasSearchableContent(next)) {
      throw new EmptyMemoryItemContentError('update');
    }
    const now = Date.now();

    this.db.prepare(`
      UPDATE memory_items
      SET
        project_id = ?,
        server_session_id = ?,
        legacy_observation_id = ?,
        kind = ?,
        type = ?,
        title = ?,
        subtitle = ?,
        text = ?,
        narrative = ?,
        facts = ?,
        concepts = ?,
        files_read = ?,
        files_modified = ?,
        metadata = ?,
        updated_at_epoch = ?
      WHERE id = ?
    `).run(
      next.projectId,
      next.serverSessionId ?? null,
      next.legacyObservationId ?? null,
      next.kind,
      next.type,
      next.title ?? null,
      next.subtitle ?? null,
      next.text ?? null,
      next.narrative ?? null,
      stringifyJson(next.facts ?? []),
      stringifyJson(next.concepts ?? []),
      stringifyJson(next.filesRead ?? []),
      stringifyJson(next.filesModified ?? []),
      stringifyJson(next.metadata),
      now,
      id,
    );

    return this.getById(id);
  }

  getSourceById(id: string): MemorySource | null {
    const row = this.db.prepare('SELECT * FROM memory_sources WHERE id = ?').get(id) as MemorySourceRow | null;
    return row ? mapMemorySourceRow(row) : null;
  }

  listByProject(projectId: string, limit = 100): MemoryItem[] {
    const rows = this.db.prepare(`
      SELECT * FROM memory_items
      WHERE project_id = ?
      ORDER BY created_at_epoch DESC
      LIMIT ?
    `).all(projectId, limit) as MemoryItemRow[];
    return rows.map(mapMemoryItemRow);
  }

  search(projectId: string, query: string, limit = 20): MemoryItem[] {
    const { words, symbols, substrings } = buildSearchQuery(query);
    if (!words && symbols.length === 0 && substrings.length === 0) return [];

    const conditions = ['memory_items.project_id = ?'];
    const parameters: Array<string | number> = [projectId];
    const ftsCondition = `memory_items.id IN (
      SELECT memory_item_id FROM memory_items_fts
      WHERE project_id = ? AND memory_items_fts MATCH ?
    )`;
    if (words) {
      conditions.push(ftsCondition);
      parameters.push(projectId, words);
    }
    const indexedFields = ['title', 'subtitle', 'text', 'narrative', 'facts', 'concepts'];
    for (const term of substrings) {
      const alternatives = [...new Set([term.literal, term.literal.normalize('NFKC')])];
      const clauses = alternatives.flatMap(literal => indexedFields.map(field => {
        parameters.push(literal);
        return `instr(lower(COALESCE(memory_items.${field}, '')), lower(?)) > 0`;
      }));
      if (term.words) {
        clauses.push(ftsCondition);
        parameters.push(projectId, term.words);
      }
      conditions.push(`(${clauses.join(' OR ')})`);
    }
    for (const symbol of symbols) {
      const literalCondition = indexedFields.map(field => `instr(COALESCE(memory_items.${field}, ''), ?) > 0`).join(' OR ');
      conditions.push(`((${literalCondition}) OR ${ftsCondition})`);
      parameters.push(...indexedFields.map(() => symbol.literal), projectId, symbol.expanded);
    }
    parameters.push(limit);
    const rows = this.db.prepare(`
      SELECT memory_items.*
      FROM memory_items
      WHERE ${conditions.join(' AND ')}
      ORDER BY memory_items.updated_at_epoch DESC
      LIMIT ?
    `).all(...parameters) as MemoryItemRow[];
    return rows.map(mapMemoryItemRow);
  }
}
