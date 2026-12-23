import { Database, type Statement } from 'bun:sqlite';
import { TableNameRow } from '../../types/database.js';
import { DATA_DIR, DB_PATH, ensurePrivateDir } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { isDirectChild, normalizePath } from '../../shared/path-utils.js';
import {
  ObservationSearchResult,
  SessionSummarySearchResult,
  UserPromptSearchResult,
  SearchOptions,
  SearchFilters,
  DateRange,
  ObservationRow
} from './types.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { resolveDateBound } from '../../shared/date-bounds.js';
import { asMs } from '../telemetry/common.js';
import { epochMs } from '../../shared/epoch-ms.js';
import {
  applySqliteConnectionPragmas,
  assertSchemaWriterCompatible,
  raiseSchemaWriterStampToAppliedInTransaction,
  BASE_SCHEMA_VERSION,
  LATEST_SCHEMA_VERSION,
  SchemaNewerThanBinaryError,
} from './connection.js';
import { projectScopeSql, scopedProjects } from './project-read-keys.js';
import { pageMatchingRows } from './stream-rows.js';

const UNSEGMENTED_SCRIPT_RANGES =
  // Script properties include supplementary Kana, decomposed/extended jamo and
  // Myanmar extension blocks outside the original ranges. Detection and run splitting must agree.
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF';

// Match the persistent indexes' existing default, including remove_diacritics=1.
const MEMORY_FTS_TOKENIZER = 'unicode61';

type AnyTermFtsTable = 'observations_fts' | 'session_summaries_fts';
interface DocFrequency {
  total: number;
  rows(word: string): number;
}

export const OBSERVATIONS_FTS_TRIGGER_NAMES = ['observations_ai', 'observations_ad', 'observations_au'];
export const SESSION_SUMMARIES_FTS_TRIGGER_NAMES = [
  'session_summaries_ai',
  'session_summaries_ad',
  'session_summaries_au',
];

export const OBSERVATIONS_FTS_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS observations_ai AFTER INSERT ON observations BEGIN
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_ad AFTER DELETE ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_au
  AFTER UPDATE OF title, subtitle, narrative, text, facts, concepts ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;
`;

export const SESSION_SUMMARIES_FTS_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS session_summaries_ai AFTER INSERT ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_ad AFTER DELETE ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_au
  AFTER UPDATE OF request, investigated, learned, completed, next_steps, notes ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;
`;

export class SessionSearch {
  private db: Database;

  /**
   * `readOnly`: the caller opened `db` read-only and owns its pragmas (the
   * context read worker). Skip the connection pragmas, which include a
   * journal-mode switch, and the FTS table/trigger repair: both write, and the
   * writer connection owns them. Temp-schema tables (the FTS5 probe and the
   * fts5vocab term-frequency tables) still work on a read-only open.
   */
  constructor(dbPathOrDb: string | Database = DB_PATH, options: { readOnly?: boolean } = {}) {
    if (dbPathOrDb instanceof Database) {
      this.db = dbPathOrDb;
    } else {
      ensurePrivateDir(DATA_DIR);
      this.db = new Database(dbPathOrDb);
    }

    assertSchemaWriterCompatible(this.db, LATEST_SCHEMA_VERSION);

    if (!options.readOnly) applySqliteConnectionPragmas(this.db);

    this._fts5Available = this.isFts5Available();

    if (!options.readOnly) this.ensureFTSTables();
  }

  private _fts5Available: boolean;

  private ensureFTSTables(): void {
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all() as TableNameRow[];
    const hasObservationsFTS = tables.some(t => t.name === 'observations_fts');
    const hasSummariesFTS = tables.some(t => t.name === 'session_summaries_fts');

    if (
      hasObservationsFTS &&
      hasSummariesFTS &&
      this.hasAllFtsTriggers(OBSERVATIONS_FTS_TRIGGER_NAMES) &&
      this.hasAllFtsTriggers(SESSION_SUMMARIES_FTS_TRIGGER_NAMES)
    ) {
      return;
    }

    if (!this.isFts5Available()) {
      logger.warn('DB', 'FTS5 not available on this platform — skipping FTS table creation (search uses ChromaDB)');
      return;
    }

    const repairingTriggersOnly = hasObservationsFTS && hasSummariesFTS;
    logger.info('DB', repairingTriggersOnly ? 'Converging FTS5 indexes and recreating missing sync triggers' : 'Creating FTS5 tables');

    try {
      this.db.transaction(() => {
        raiseSchemaWriterStampToAppliedInTransaction(this.db, LATEST_SCHEMA_VERSION, BASE_SCHEMA_VERSION);
        const currentTables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all() as TableNameRow[];
        const createObservations = !currentTables.some(t => t.name === 'observations_fts');
        const createSummaries = !currentTables.some(t => t.name === 'session_summaries_fts');
        const repairObservations = !createObservations && !this.hasAllFtsTriggers(OBSERVATIONS_FTS_TRIGGER_NAMES);
        const repairSummaries = !createSummaries && !this.hasAllFtsTriggers(SESSION_SUMMARIES_FTS_TRIGGER_NAMES);
        this.createFTSTablesAndTriggers(createObservations, createSummaries);
        if (repairObservations) {
          this.rebuildFtsIndex('observations_fts');
          this.db.run(OBSERVATIONS_FTS_TRIGGERS_SQL);
        }
        if (repairSummaries) {
          this.rebuildFtsIndex('session_summaries_fts');
          this.db.run(SESSION_SUMMARIES_FTS_TRIGGERS_SQL);
        }
      }).immediate();
      logger.info('DB', repairingTriggersOnly ? 'FTS5 indexes converged and sync triggers recreated' : 'FTS5 tables created successfully');
    } catch (error) {
      if (error instanceof SchemaNewerThanBinaryError) {
        throw error;
      }
      this._fts5Available = false;
      logger.warn('DB', 'FTS5 table creation failed — search will use ChromaDB and LIKE queries', {}, error instanceof Error ? error : undefined);
    }
  }

  private hasAllFtsTriggers(names: string[]): boolean {
    const placeholders = names.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${placeholders})`)
      .all(...names) as { name: string }[];
    return rows.length === names.length;
  }

  private rebuildFtsIndex(ftsTable: 'observations_fts' | 'session_summaries_fts'): void {
    this.db.run(`INSERT INTO ${ftsTable}(${ftsTable}) VALUES('rebuild')`);
  }

  private isFts5Available(): boolean {
    try {
      this.db.run('CREATE VIRTUAL TABLE temp._fts5_probe USING fts5(test_column)');
      this.db.run('DROP TABLE temp._fts5_probe');
      return true;
    } catch (error) {
      logger.debug('DB', 'FTS5 probe failed — FTS5 unavailable on this platform', undefined, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private canReadFtsIndex(table: 'observations_fts' | 'session_summaries_fts'): boolean {
    try {
      this.db.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT 0`).all('"fts_read_probe"');
      return true;
    } catch {
      return false;
    }
  }

  private createFTSTablesAndTriggers(createObservations: boolean, createSummaries: boolean): void {
    if (createObservations) {
      this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
          title,
          subtitle,
          narrative,
          text,
          facts,
          concepts,
          content='observations',
          content_rowid='id',
          tokenize='${MEMORY_FTS_TOKENIZER}'
        );
      `);

      this.db.run(`
        INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
        SELECT id, title, subtitle, narrative, text, facts, concepts
        FROM observations;
      `);

      this.db.run(OBSERVATIONS_FTS_TRIGGERS_SQL);
    }

    if (createSummaries) {
      this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
          request,
          investigated,
          learned,
          completed,
          next_steps,
          notes,
          content='session_summaries',
          content_rowid='id',
          tokenize='${MEMORY_FTS_TOKENIZER}'
        );
      `);

      this.db.run(`
        INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
        SELECT id, request, investigated, learned, completed, next_steps, notes
        FROM session_summaries;
      `);

      this.db.run(SESSION_SUMMARIES_FTS_TRIGGERS_SQL);
    }
  }

  private buildFilterClause(
    filters: SearchFilters,
    params: any[],
    tableAlias: string = 'o'
  ): string {
    const conditions: string[] = [];

    const projects = scopedProjects(filters);
    if (projects.length > 0) {
      const scope = projectScopeSql(tableAlias, projects, { includeMerged: true });
      conditions.push(scope.sql);
      params.push(...scope.params);
    }

    if (filters.platformSource) {
      conditions.push(
        `COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = ${tableAlias}.memory_session_id), ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`
      );
      params.push(normalizePlatformSource(filters.platformSource));
    }

    if (filters.type) {
      if (Array.isArray(filters.type)) {
        const placeholders = filters.type.map(() => '?').join(',');
        conditions.push(`${tableAlias}.type IN (${placeholders})`);
        params.push(...filters.type);
      } else {
        conditions.push(`${tableAlias}.type = ?`);
        params.push(filters.type);
      }
    }

    if (filters.dateRange) {
      const { start, end } = filters.dateRange;
      const epoch = asMs(`${tableAlias}.created_at_epoch`);
      if (start != null && start !== '') {
        conditions.push(`${epoch} >= ?`);
        params.push(resolveDateBound(start, 'start'));
      }
      if (end != null && end !== '') {
        conditions.push(`${epoch} <= ?`);
        params.push(resolveDateBound(end, 'end'));
      }
    }

    if (filters.concepts) {
      const concepts = Array.isArray(filters.concepts) ? filters.concepts : [filters.concepts];
      const conceptColumn = `${tableAlias}.concepts`;
      const conceptArray = `CASE WHEN json_valid(${conceptColumn}) THEN CASE
        WHEN json_type(${conceptColumn}) = 'array' THEN ${conceptColumn}
        WHEN json_type(${conceptColumn}) = 'text' THEN json_array(json_extract(${conceptColumn}, '$'))
        ELSE json_array(${conceptColumn}) END ELSE json_array(${conceptColumn}) END`;
      const conceptConditions = concepts.map(() => {
        return `EXISTS (SELECT 1 FROM json_each(${conceptArray}) WHERE type = 'text' AND value = ?)`;
      });
      if (conceptConditions.length > 0) {
        conditions.push(`(${conceptConditions.join(' OR ')})`);
        params.push(...concepts);
      }
    }

    if (filters.files) {
      const files = Array.isArray(filters.files) ? filters.files : [filters.files];
      const changedFilesColumn = tableAlias === 's' ? 'files_edited' : 'files_modified';
      const fileConditions = files.map(() => {
        return `(
          EXISTS (SELECT 1 FROM json_each(${SessionSearch.fileArrayJson(`${tableAlias}.files_read`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
          OR EXISTS (SELECT 1 FROM json_each(${SessionSearch.fileArrayJson(`${tableAlias}.${changedFilesColumn}`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
        )`;
      });
      if (fileConditions.length > 0) {
        conditions.push(`(${fileConditions.join(' OR ')})`);
        files.forEach(file => {
          // Compare equivalent separators before escaping literal LIKE characters.
          const literal = file.replace(/\\/g, '/').replace(/[\\%_]/g, '\\$&');
          params.push(`%${literal}%`, `%${literal}%`);
        });
      }
    }

    return conditions.length > 0 ? conditions.join(' AND ') : '';
  }

  private static readonly UNSEGMENTED_SCRIPT = new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]`, 'u');

  private static readonly UNSEGMENTED_RUN =
    new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]+|[^\\s${UNSEGMENTED_SCRIPT_RANGES}]+`, 'gu');

  static readonly MAX_SUBSTRING_TERMS = 500;

  private static substringTerms(query: string): string[] {
    const distinct = new Set<string>();
    for (const match of query.matchAll(SessionSearch.UNSEGMENTED_RUN)) {
      distinct.add(match[0]);
      if (distinct.size >= SessionSearch.MAX_SUBSTRING_TERMS) break;
    }
    return [...distinct];
  }

  private static buildSubstringClause(
    query: string,
    columns: string[],
    combinator: 'AND' | 'OR' = 'AND'
  ): { clause: string; params: string[]; termCount: number } {
    const terms = SessionSearch.substringTerms(query);
    if (terms.length === 0) {
      terms.push(query);
    }
    const params: string[] = [];
    const groups = terms.map(term => {
      const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      for (let i = 0; i < columns.length; i += 1) {
        params.push(pattern);
      }
      return `(${columns.map(column => `${column} LIKE ? ESCAPE '\\'`).join(' OR ')})`;
    });
    return { clause: `(${groups.join(` ${combinator} `)})`, params, termCount: terms.length };
  }

  private static readonly MIN_ANY_TERM_TOKENS = 3;

  private static buildFTSMatchQuery(query: string): string {
    const tokens = (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token));
    if (tokens.length === 0) {
      return `"${query.replace(/"/g, '""')}"`;
    }

    return tokens
      .map(token => `"${token.replace(/"/g, '""')}"`)
      .join(' AND ');
  }

  private readonly vocabLookups = new Map<AnyTermFtsTable, Statement | null>();

  private buildFTSAnyTermQuery(query: string, ftsTable: AnyTermFtsTable): string | null {
    const tokens = (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token));
    if (tokens.length < SessionSearch.MIN_ANY_TERM_TOKENS) {
      return null;
    }

    const seen = new Set<string>();
    const distinct = tokens.filter(token => {
      const key = token.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const frequency = this.termDocFrequency(ftsTable);
    const length = [...query].length;
    let picked: string[];
    if (!frequency) {
      picked = distinct.slice(0, 40);
    } else if (length < 600) {
      const cap = length < 200 ? 40 : 60;
      const commonLimit = Math.max(frequency.total * 0.30, 2);
      const ranked = distinct.map(token => {
        const words = token.match(/[\p{L}\p{N}]+/gu) ?? [];
        return { token, rows: words.length ? Math.min(...words.map(word => frequency.rows(word.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '')))) : 0 };
      });
      const kept = ranked.filter(item => item.rows < commonLimit);
      if (kept.length > cap) kept.sort((a, b) => a.rows - b.rows);
      const selected = kept.slice(0, cap);
      picked = selected.map(item => item.token);
      if (!selected.some(item => item.rows > 0)) {
        // Preserve zero-frequency Unicode terms: estimates need not match unicode61 folding.
        let documents = 0;
        for (const { token, rows } of ranked.filter(item => item.rows >= commonLimit).sort((a, b) => a.rows - b.rows)) {
          if (picked.length === cap) break;
          const candidates = /[^\x00-\x7F]/.test(token) ? frequency.total : rows;
          if (documents + candidates > 1024) continue;
          picked.push(token);
          documents += candidates;
        }
      }
    } else {
      const commonLimit = Math.max(frequency.total * 0.02, 2);
      const indexedWords = this.indexedQueryWords(query);
      picked = indexedWords === null ? distinct.slice(0, 40) : [];
      if (indexedWords !== null) {
        const words = new Set(indexedWords.filter(word => [...word].length >= 3));
        for (const word of words) {
          const rows = frequency.rows(word);
          if (rows > 0 && rows < commonLimit) {
            picked.push(word);
            if (picked.length === 40) break;
          }
        }
      }
    }

    if (picked.length === 0) return null;
    return picked
      .map(token => `"${token.replace(/"/g, '""')}"`)
      .join(' OR ');
  }

  // FTS scores every matching row before LIMIT, so broad OR terms need a bound too.
  private termDocFrequency(ftsTable: AnyTermFtsTable): DocFrequency | null {
    if (!this.vocabLookups.has(ftsTable)) {
      let lookup: Statement | null = null;
      try {
        this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${ftsTable}_vocab USING fts5vocab(main, '${ftsTable}', 'row')`);
        lookup = this.db.prepare(`SELECT doc FROM temp.${ftsTable}_vocab WHERE term = ?`);
      } catch (error) {
        logger.debug('DB', 'FTS vocabulary unavailable; capping fallback terms without frequencies', { ftsTable }, error instanceof Error ? error : undefined);
      }
      this.vocabLookups.set(ftsTable, lookup);
    }
    const lookup = this.vocabLookups.get(ftsTable);
    if (!lookup) return null;
    try {
      const table = ftsTable === 'observations_fts' ? 'observations' : 'session_summaries';
      const total = (this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
      const counts = new Map<string, number>();
      return {
        total,
        rows: term => {
          let count = counts.get(term);
          if (count === undefined) {
            count = (lookup.get(term) as { doc: number } | null)?.doc ?? 0;
            counts.set(term, count);
          }
          return count;
        },
      };
    } catch (error) {
      logger.debug('DB', 'FTS vocabulary lookup failed; capping fallback terms without frequencies', { ftsTable }, error instanceof Error ? error : undefined);
      this.vocabLookups.set(ftsTable, null);
      return null;
    }
  }

  private queryWordReader: { clear: Statement; insert: Statement; read: Statement } | null | undefined;

  /**
   * Read the words SQLite actually indexes, in their original order. NFD accent stripping is not unicode61:
   * it keeps non-Latin accents, folds final sigma, and preserves compound Latin accents in its default mode.
   * The one-document contentless index lives only in this connection's temp schema, including on read-only
   * database opens. Clear it after every query so neither indexed query words nor content accumulate.
   */
  private indexedQueryWords(query: string): string[] | null {
    try {
      if (this.queryWordReader === undefined) {
        this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words
          USING fts5(text, content='', tokenize='${MEMORY_FTS_TOKENIZER}')`);
        this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words_vocab
          USING fts5vocab(temp, '_any_term_words', 'instance')`);
        this.queryWordReader = {
          clear: this.db.prepare("INSERT INTO temp._any_term_words(_any_term_words) VALUES ('delete-all')"),
          insert: this.db.prepare('INSERT INTO temp._any_term_words(rowid, text) VALUES (1, ?)'),
          read: this.db.prepare('SELECT term FROM temp._any_term_words_vocab ORDER BY offset'),
        };
      }
      const reader = this.queryWordReader;
      if (!reader) return null;
      // A failed read or cleanup must also undo the insertion. Contentless FTS inserts at the same rowid
      // do not remove its old indexed words, so leaving any behind would pollute another reader's query.
      return this.db.transaction(() => {
        reader.insert.run(query);
        const words = (reader.read.all() as { term: string }[]).map(row => row.term);
        reader.clear.run();
        return words;
      })();
    } catch (error) {
      this.queryWordReader = null;
      logger.debug('DB', 'FTS5 query tokenizer unavailable; any-term queries are capped without frequencies', {}, error instanceof Error ? error : undefined);
      return null;
    }
  }


  private buildOrderClause(orderBy: SearchOptions['orderBy'] = 'relevance', hasFTS: boolean = true, ftsTable: string = 'observations_fts'): string {
    const epoch = asMs('o.created_at_epoch');
    switch (orderBy) {
      case 'relevance':
        return hasFTS ? `ORDER BY ${ftsTable}.rank ASC` : `ORDER BY ${epoch} DESC`;
      case 'date_desc':
        return `ORDER BY ${epoch} DESC, o.id DESC`;
      case 'date_asc':
        return `ORDER BY ${epoch} ASC, o.id ASC`;
      default:
        return `ORDER BY ${epoch} DESC`;
    }
  }

  private searchObservationsBySubstring(
    query: string,
    filters: SearchFilters,
    orderBy: SearchOptions['orderBy'],
    limit: number,
    offset: number
  ): ObservationSearchResult[] {
    const match = SessionSearch.buildSubstringClause(query, [
      'o.title', 'o.subtitle', 'o.narrative', 'o.text', 'o.facts', 'o.concepts',
    ]);
    const filterParams: any[] = [];
    const filterClause = this.buildFilterClause(filters, filterParams, 'o');

    const sql = `
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${match.clause}
      ${filterClause ? 'AND ' + filterClause : ''}
      ${this.buildOrderClause(orderBy, false)}
      LIMIT ? OFFSET ?
    `;

    return this.db.prepare(sql).all(...match.params, ...filterParams, limit, offset) as ObservationSearchResult[];
  }

  private searchSessionsBySubstring(
    query: string,
    filters: SearchFilters,
    orderBy: SearchOptions['orderBy'],
    limit: number,
    offset: number
  ): SessionSummarySearchResult[] {
    const match = SessionSearch.buildSubstringClause(query, [
      's.request', 's.investigated', 's.learned', 's.completed', 's.next_steps', 's.notes',
    ]);
    const filterOptions = { ...filters };
    delete filterOptions.type;
    delete filterOptions.concepts;
    const filterParams: any[] = [];
    const filterClause = this.buildFilterClause(filterOptions, filterParams, 's');
    const epoch = asMs('s.created_at_epoch');
    const orderClause = orderBy === 'date_asc'
      ? `ORDER BY ${epoch} ASC, s.id ASC`
      : `ORDER BY ${epoch} DESC, s.id DESC`;

    const sql = `
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${match.clause}
      ${filterClause ? 'AND ' + filterClause : ''}
      ${orderClause}
      LIMIT ? OFFSET ?
    `;

    return this.db.prepare(sql).all(...match.params, ...filterParams, limit, offset) as SessionSummarySearchResult[];
  }

  searchObservations(query: string | undefined, options: SearchOptions = {}): ObservationSearchResult[] {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'relevance', skipSubstringFallback = false, ...filters } = options;

    if (!query) {
      const filterClause = this.buildFilterClause(filters, params, 'o');
      if (!filterClause) {
        return [];
      }

      const orderClause = this.buildOrderClause(orderBy, false);

      const sql = `
        SELECT o.*, o.discovery_tokens
        FROM observations o
        WHERE ${filterClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.push(limit, offset);
      return this.db.prepare(sql).all(...params) as ObservationSearchResult[];
    }

    const unsegmented = SessionSearch.UNSEGMENTED_SCRIPT.test(query);
    if (unsegmented) {
      const substringRows = this.searchObservationsBySubstring(query, filters, orderBy, limit, offset);
      if (substringRows.length > 0 || (offset > 0 && this.searchObservationsBySubstring(query, filters, orderBy, 1, 0).length > 0)) {
        return substringRows;
      }
      if (!this._fts5Available && !this.canReadFtsIndex('observations_fts')) {
        return substringRows;
      }
    }

    if (this._fts5Available || this.canReadFtsIndex('observations_fts')) {
      const filterClause = this.buildFilterClause(filters, params, 'o');
      const orderClause = this.buildOrderClause(orderBy, true, 'observations_fts');

      const sql = `
        SELECT o.*, o.discovery_tokens
        FROM observations o
        JOIN observations_fts ON observations_fts.rowid = o.id
        WHERE observations_fts MATCH ?
        ${filterClause ? 'AND ' + filterClause : ''}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.unshift(SessionSearch.buildFTSMatchQuery(query));

      let rows: ObservationSearchResult[];
      try {
        rows = this.db.prepare(sql).all(...params, limit, offset) as ObservationSearchResult[];
      } catch (error) {
        logger.warn('DB', 'FTS5 observation search failed', {}, error instanceof Error ? error : undefined);
        throw error;
      }
      if (rows.length > 0 || (offset > 0 && this.db.prepare(sql).all(...params, 1, 0).length > 0)) {
        return rows;
      }
      if (!skipSubstringFallback && !unsegmented) {
        const substringRows = this.searchObservationsBySubstring(query, filters, orderBy, limit, offset);
        if (substringRows.length > 0 || (offset > 0 && this.searchObservationsBySubstring(query, filters, orderBy, 1, 0).length > 0)) {
          return substringRows;
        }
        return this.searchFtsAnyTerm<ObservationSearchResult>(sql, query, params, limit, offset, 'observations_fts') ?? substringRows;
      }
      return this.searchFtsAnyTerm<ObservationSearchResult>(sql, query, params, limit, offset, 'observations_fts') ?? [];
    }

    return this.searchObservationsBySubstring(query, filters, orderBy, limit, offset);
  }

  searchSessions(query: string | undefined, options: SearchOptions = {}): SessionSummarySearchResult[] {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'relevance', skipSubstringFallback = false, ...filters } = options;

    if (!query) {
      const filterOptions = { ...filters };
      delete filterOptions.type;
      delete filterOptions.concepts;
      const filterClause = this.buildFilterClause(filterOptions, params, 's');
      if (!filterClause) {
        return [];
      }

      const orderClause = orderBy === 'date_asc'
        ? `ORDER BY ${asMs('s.created_at_epoch')} ASC, s.id ASC`
        : `ORDER BY ${asMs('s.created_at_epoch')} DESC, s.id DESC`;

      const sql = `
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        WHERE ${filterClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.push(limit, offset);
      return this.db.prepare(sql).all(...params) as SessionSummarySearchResult[];
    }

    const unsegmented = SessionSearch.UNSEGMENTED_SCRIPT.test(query);
    if (unsegmented) {
      const substringRows = this.searchSessionsBySubstring(query, filters, orderBy, limit, offset);
      if (substringRows.length > 0 || (offset > 0 && this.searchSessionsBySubstring(query, filters, orderBy, 1, 0).length > 0)) {
        return substringRows;
      }
      if (!this._fts5Available && !this.canReadFtsIndex('session_summaries_fts')) {
        return substringRows;
      }
    }

    if (this._fts5Available || this.canReadFtsIndex('session_summaries_fts')) {
      const filterOptions = { ...filters };
      delete filterOptions.type;
      delete filterOptions.concepts;
      const filterClause = this.buildFilterClause(filterOptions, params, 's');

      const orderClause = orderBy === 'date_asc'
        ? `ORDER BY ${asMs('s.created_at_epoch')} ASC, s.id ASC`
        : orderBy === 'date_desc'
          ? `ORDER BY ${asMs('s.created_at_epoch')} DESC, s.id DESC`
          : 'ORDER BY session_summaries_fts.rank ASC';

      const sql = `
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        JOIN session_summaries_fts ON session_summaries_fts.rowid = s.id
        WHERE session_summaries_fts MATCH ?
        ${filterClause ? 'AND ' + filterClause : ''}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.unshift(SessionSearch.buildFTSMatchQuery(query));

      let rows: SessionSummarySearchResult[];
      try {
        rows = this.db.prepare(sql).all(...params, limit, offset) as SessionSummarySearchResult[];
      } catch (error) {
        logger.warn('DB', 'FTS5 session search failed', {}, error instanceof Error ? error : undefined);
        throw error;
      }
      if (rows.length > 0 || (offset > 0 && this.db.prepare(sql).all(...params, 1, 0).length > 0)) {
        return rows;
      }
      if (!skipSubstringFallback && !unsegmented) {
        const substringRows = this.searchSessionsBySubstring(query, filters, orderBy, limit, offset);
        if (substringRows.length > 0 || (offset > 0 && this.searchSessionsBySubstring(query, filters, orderBy, 1, 0).length > 0)) {
          return substringRows;
        }
        return this.searchFtsAnyTerm<SessionSummarySearchResult>(sql, query, params, limit, offset, 'session_summaries_fts') ?? substringRows;
      }
      return this.searchFtsAnyTerm<SessionSummarySearchResult>(sql, query, params, limit, offset, 'session_summaries_fts') ?? [];
    }

    return this.searchSessionsBySubstring(query, filters, orderBy, limit, offset);
  }

  private searchFtsAnyTerm<T>(sql: string, query: string, params: any[], limit: number, offset: number, ftsTable: AnyTermFtsTable): T[] | null {
    const anyTermQuery = this.buildFTSAnyTermQuery(query, ftsTable);
    if (!anyTermQuery) {
      return null;
    }
    const anyTermParams = [anyTermQuery, ...params.slice(1)];
    const rows = this.db.prepare(sql).all(...anyTermParams, limit, offset) as T[];
    if (rows.length > 0 || (offset > 0 && this.db.prepare(sql).all(...anyTermParams, 1, 0).length > 0)) {
      return rows;
    }
    return null;
  }

  findByConcept(concept: string, options: SearchOptions = {}): ObservationSearchResult[] {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'date_desc', ...filters } = options;

    const conceptFilters = { ...filters, concepts: concept };
    const filterClause = this.buildFilterClause(conceptFilters, params, 'o');
    const orderClause = this.buildOrderClause(orderBy, false);

    const sql = `
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${filterClause}
      ${orderClause}
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    return this.db.prepare(sql).all(...params) as ObservationSearchResult[];
  }

  private hasDirectChildFile(obs: ObservationSearchResult, folderPath: string): boolean {
    const checkFiles = (filesJson: string | null): boolean => {
      if (!filesJson) return false;
      try {
        const files = JSON.parse(filesJson);
        if (Array.isArray(files)) {
          return files.some(f => typeof f === 'string' && isDirectChild(f, folderPath));
        }
      } catch (error) {
        logger.debug('DB', `Failed to parse files JSON for observation ${obs.id}`, undefined, error instanceof Error ? error : undefined);
      }
      return false;
    };

    return checkFiles(obs.files_modified) || checkFiles(obs.files_read);
  }

  private hasDirectChildFileSession(session: SessionSummarySearchResult, folderPath: string): boolean {
    const checkFiles = (filesJson: string | null): boolean => {
      if (!filesJson) return false;
      try {
        const files = JSON.parse(filesJson);
        if (Array.isArray(files)) {
          return files.some(f => typeof f === 'string' && isDirectChild(f, folderPath));
        }
      } catch (error) {
        logger.debug('DB', `Failed to parse files JSON for session summary ${session.id}`, undefined, error instanceof Error ? error : undefined);
      }
      return false;
    };

    return checkFiles(session.files_read) || checkFiles(session.files_edited);
  }

  private static filePathPatterns(filePath: string, isFolder: boolean): string[] {
    // A dot names the relative root, not a character required in its filenames.
    // Let the direct-child predicate select root files (including Makefile and
    // LICENSE) before pagination, just as it does for other folder candidates.
    if (isFolder && normalizePath(filePath) === '.') return ['%'];

    const escape = (value: string) => value.replace(/[\\%_]/g, '\\$&');
    const variants = [filePath, normalizePath(filePath), normalizePath(filePath).replaceAll('/', '\\')];
    const patterns = [...new Set(variants)].map(value => `%${escape(value)}%`);
    if (!isFolder || !/^([A-Za-z]:)?[\\/]/.test(filePath)) {
      return patterns;
    }
    const segments = normalizePath(filePath).split('/').filter(segment => segment.length > 0);
    const firstRelativeSegment = /^[A-Za-z]:$/.test(segments[0] ?? '') ? 1 : 0;
    for (let start = firstRelativeSegment; start < segments.length; start += 1) {
      const trailing = segments.slice(start);
      for (const separator of ['/', '\\']) {
        const prefix = trailing.join(separator) + separator;
        patterns.push(`${escape(prefix)}%`, `${escape('.' + separator + prefix)}%`);
      }
    }
    return patterns;
  }

  private static fileArrayJson(column: string): string {
    return `CASE WHEN json_valid(${column}) THEN CASE WHEN json_type(${column}) = 'array' THEN ${column} ELSE '[]' END ELSE '[]' END`;
  }

  private static jsonArrayLikeClause(columns: string[], patternCount: number): string {
    const anyPattern = Array.from({ length: patternCount }, () => "type = 'text' AND value LIKE ? ESCAPE '\\'").join(' OR ');
    return `(${columns.map(column => `EXISTS (SELECT 1 FROM json_each(${SessionSearch.fileArrayJson(column)}) WHERE ${anyPattern})`).join(' OR ')})`;
  }

  /** An ID filter either verifies ranked candidates or pages the unranked remainder without re-reading summaries. */
  findByFile(
    filePath: string,
    options: SearchOptions = {},
    idFilter?: { includeIds?: number[]; excludeIds?: number[] },
  ): {
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
  } {
    const includeIds = idFilter?.includeIds;
    const verifyingIds = includeIds !== undefined;
    if (verifyingIds && includeIds.length === 0) {
      return { observations: [], sessions: [] };
    }
    const excludeIds = idFilter?.excludeIds;
    const excludingIds = excludeIds !== undefined && excludeIds.length > 0;
    const skipSessions = idFilter !== undefined;

    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'date_desc', isFolder = false, ...filters } = options;
    delete filters.files;

    const paginationSql = isFolder || verifyingIds ? '' : 'LIMIT ? OFFSET ?';
    const pathPatterns = SessionSearch.filePathPatterns(filePath, isFolder);

    const filterClause = this.buildFilterClause(filters, params, 'o');
    const idClauses: string[] = [];
    if (verifyingIds) {
      idClauses.push('o.id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(includeIds));
    }
    if (excludingIds) {
      idClauses.push('o.id NOT IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(excludeIds));
    }
    params.push(...pathPatterns, ...pathPatterns);
    const whereClause = [
      filterClause,
      ...idClauses,
      SessionSearch.jsonArrayLikeClause(['o.files_read', 'o.files_modified'], pathPatterns.length),
    ].filter(Boolean).join(' AND ');
    const orderClause = `${this.buildOrderClause(orderBy, false)}, o.id ${orderBy === 'date_asc' ? 'ASC' : 'DESC'}`;

    const observationsSql = `
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${whereClause}
      ${orderClause}
      ${paginationSql}
    `;

    if (!isFolder && !verifyingIds) params.push(limit, offset);

    const observationStatement = this.db.prepare(observationsSql);
    if (verifyingIds) {
      const observations = (observationStatement.all(...params) as ObservationSearchResult[])
        .filter(obs => !isFolder || this.hasDirectChildFile(obs, filePath));
      return { observations, sessions: [] };
    }

    const observations = isFolder
      ? pageMatchingRows<ObservationSearchResult>(
          observationStatement,
          params,
          obs => this.hasDirectChildFile(obs, filePath),
          { limit, offset },
        )
      : observationStatement.all(...params) as ObservationSearchResult[];

    if (skipSessions) {
      return { observations, sessions: [] };
    }

    const sessionParams: any[] = [];
    const sessionFilters = { ...filters };
    delete sessionFilters.type; 

    const baseConditions: string[] = [];
    const sessionProjects = scopedProjects(sessionFilters);
    if (sessionProjects.length > 0) {
      const scope = projectScopeSql('s', sessionProjects, { includeMerged: true });
      baseConditions.push(scope.sql);
      sessionParams.push(...scope.params);
    }

    if (sessionFilters.platformSource) {
      baseConditions.push(
        `COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = s.memory_session_id), ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`
      );
      sessionParams.push(normalizePlatformSource(sessionFilters.platformSource));
    }

    if (sessionFilters.dateRange) {
      const { start, end } = sessionFilters.dateRange;
      if (start != null && start !== '') {
        baseConditions.push(`${asMs('s.created_at_epoch')} >= ?`);
        sessionParams.push(resolveDateBound(start, 'start'));
      }
      if (end != null && end !== '') {
        baseConditions.push(`${asMs('s.created_at_epoch')} <= ?`);
        sessionParams.push(resolveDateBound(end, 'end'));
      }
    }

    baseConditions.push(SessionSearch.jsonArrayLikeClause(['s.files_read', 's.files_edited'], pathPatterns.length));
    sessionParams.push(...pathPatterns, ...pathPatterns);

    const sessionsSql = `
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${baseConditions.join(' AND ')}
      ORDER BY ${asMs('s.created_at_epoch')} ${orderBy === 'date_asc' ? 'ASC' : 'DESC'}, s.id ${orderBy === 'date_asc' ? 'ASC' : 'DESC'}
      ${paginationSql}
    `;

    if (!isFolder) sessionParams.push(limit, offset);

    const sessionStatement = this.db.prepare(sessionsSql);
    const sessions = isFolder
      ? pageMatchingRows<SessionSummarySearchResult>(
          sessionStatement,
          sessionParams,
          row => this.hasDirectChildFileSession(row, filePath),
          { limit, offset },
        )
      : sessionStatement.all(...sessionParams) as SessionSummarySearchResult[];

    return { observations, sessions };
  }

  findByType(
    type: ObservationRow['type'] | ObservationRow['type'][],
    options: SearchOptions = {}
  ): ObservationSearchResult[] {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'date_desc', ...filters } = options;

    const typeFilters = { ...filters, type };
    const filterClause = this.buildFilterClause(typeFilters, params, 'o');
    const orderClause = this.buildOrderClause(orderBy, false);

    const sql = `
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${filterClause}
      ${orderClause}
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    return this.db.prepare(sql).all(...params) as ObservationSearchResult[];
  }

  searchUserPrompts(query: string | undefined, options: SearchOptions = {}): UserPromptSearchResult[] {
    const params: any[] = [];
    const { limit = 20, offset = 0, orderBy = 'relevance', ...filters } = options;

    const baseConditions: string[] = [];
    const projects = scopedProjects(filters);
    if (projects.length > 0) {
      const scope = projectScopeSql('s', projects, { includeMerged: false });
      baseConditions.push(scope.sql);
      params.push(...scope.params);
    }

    if (filters.platformSource) {
      baseConditions.push(`COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`);
      params.push(normalizePlatformSource(filters.platformSource));
    }

    if (filters.dateRange) {
      const { start, end } = filters.dateRange;
      const epoch = asMs('up.created_at_epoch');
      if (start != null && start !== '') {
        baseConditions.push(`${epoch} >= ?`);
        params.push(resolveDateBound(start, 'start'));
      }
      if (end != null && end !== '') {
        baseConditions.push(`${epoch} <= ?`);
        params.push(resolveDateBound(end, 'end'));
      }
    }

    if (!query) {
      if (baseConditions.length === 0) {
        return [];
      }

      const whereClause = `WHERE ${baseConditions.join(' AND ')}`;
      const epoch = asMs('up.created_at_epoch');
      const orderClause = orderBy === 'date_asc'
        ? `ORDER BY ${epoch} ASC, up.id ASC`
        : `ORDER BY ${epoch} DESC, up.id DESC`;

      const sql = `
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.push(limit, offset);
      return this.db.prepare(sql).all(...params) as UserPromptSearchResult[];
    }

    // Every term must appear, in any order, as in observation and summary search.
    // For 3+ terms, fall back to any-term matching when no prompt contains every term.
    if (orderBy !== 'date_asc' && orderBy !== 'date_desc') {
      return this.searchUserPromptsByRelevance(query, baseConditions, params, limit, offset);
    }

    const orderClause = orderBy === 'date_asc'
      ? `ORDER BY ${asMs('up.created_at_epoch')} ASC, up.id ASC`
      : `ORDER BY ${asMs('up.created_at_epoch')} DESC, up.id DESC`;

    const runDateQuery = (
      combinator: 'AND' | 'OR',
      pageLimit: number,
      pageOffset: number
    ): { rows: UserPromptSearchResult[]; termCount: number } => {
      const match = SessionSearch.buildSubstringClause(query, ['up.prompt_text'], combinator);
      const conditions = [...baseConditions, match.clause];
      const queryParams = [...params, ...match.params, pageLimit, pageOffset];
      const whereClause = `WHERE ${conditions.join(' AND ')}`;
      const sql = `
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;
      return {
        rows: this.db.prepare(sql).all(...queryParams) as UserPromptSearchResult[],
        termCount: match.termCount,
      };
    };

    const allTerm = runDateQuery('AND', limit, offset);
    if (
      allTerm.rows.length > 0
      || allTerm.termCount < SessionSearch.MIN_ANY_TERM_TOKENS
      || (offset > 0 && runDateQuery('AND', 1, 0).rows.length > 0)
    ) {
      return allTerm.rows;
    }
    return runDateQuery('OR', limit, offset).rows;
  }

  /**
   * Relevance order: Okapi BM25 (k1 = 1.2, b = 0.75) over the prompts that
   * hold every term, as FTS5's bm25() ranks observations, falling back to
   * any-term matching for 3+ terms when no prompt holds every term. Prompts
   * have no full-text index, so one scan of the search scope (project,
   * platform and date filters) reads each term's document frequency, the
   * average length, and the term counts of the matching prompts. A term count
   * is its case-insensitive occurrences, the way LIKE matches it. A tie goes
   * to the newer prompt.
   */
  private searchUserPromptsByRelevance(
    query: string,
    scopeConditions: string[],
    scopeParams: any[],
    limit: number,
    offset: number
  ): UserPromptSearchResult[] {
    let terms = SessionSearch.substringTerms(query);
    if (terms.length === 0) terms = [query];
    const patterns = terms.map(term => `%${term.replace(/[\\%_]/g, '\\$&')}%`);
    const where = scopeConditions.length > 0 ? `WHERE ${scopeConditions.join(' AND ')}` : '';
    const index = terms.map((_, i) => i);
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(0, Number(limit) || 0);
    const topK = safeOffset + safeLimit;
    if (safeLimit === 0) return [];

    // SQLite's lower() on both sides: LIKE folds ASCII case only.
    const iterateRelevanceQuery = (combinator: 'AND' | 'OR') => this.db.prepare(`
      WITH scope AS MATERIALIZED (
        SELECT up.id, up.created_at_epoch, length(up.prompt_text) AS len,
          ${index.map(i => `(up.prompt_text LIKE ? ESCAPE '\\') AS m${i}`).join(', ')}
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${where}
      ),
      stats AS (
        SELECT COUNT(*) AS n, AVG(len) AS avg_len, ${index.map(i => `SUM(m${i}) AS df${i}`).join(', ')}
        FROM scope
      )
      SELECT scope.id, scope.created_at_epoch, scope.len, stats.*,
        ${index.map(i => `length(up.prompt_text) - length(replace(lower(up.prompt_text), lower(?), '')) AS c${i}`).join(', ')}
      FROM scope
      CROSS JOIN stats
      JOIN user_prompts up ON up.id = scope.id
      WHERE ${index.map(i => `scope.m${i}`).join(` ${combinator} `)}
    `).iterate(...patterns, ...scopeParams, ...terms) as IterableIterator<Record<string, number>>;

    const k1 = 1.2;
    const b = 0.75;
    // SQLite's length() counts code points; a JS string's length counts UTF-16
    // units, so a supplementary character such as 𠮷 would count as half an occurrence.
    const termLengths = terms.map(term => Array.from(term).length);

    type RankedPrompt = { id: number; createdAt: number; score: number };
    const isBetter = (a: RankedPrompt, c: RankedPrompt): boolean =>
      a.score !== c.score ? a.score > c.score : a.createdAt !== c.createdAt ? a.createdAt > c.createdAt : a.id > c.id;

    const collectTopK = (combinator: 'AND' | 'OR'): RankedPrompt[] => {
      // Min-heap of size <= topK where heap[0] is the worst retained entry.
      const heap: RankedPrompt[] = [];
      let avgLength = 1;
      let idf: number[] | null = null;
      const siftUp = (pos: number) => {
        while (pos > 0) {
          const parent = (pos - 1) >> 1;
          if (!isBetter(heap[parent], heap[pos])) break;
          [heap[parent], heap[pos]] = [heap[pos], heap[parent]];
          pos = parent;
        }
      };
      const siftDown = (pos: number) => {
        const len = heap.length;
        for (;;) {
          const left = pos * 2 + 1;
          const right = left + 1;
          let worst = pos;
          if (left < len && isBetter(heap[worst], heap[left])) worst = left;
          if (right < len && isBetter(heap[worst], heap[right])) worst = right;
          if (worst === pos) break;
          [heap[pos], heap[worst]] = [heap[worst], heap[pos]];
          pos = worst;
        }
      };

      for (const row of iterateRelevanceQuery(combinator)) {
        if (!idf) {
          const n = row.n;
          avgLength = row.avg_len || 1;
          idf = index.map(i => Math.log(1 + (n - row[`df${i}`] + 0.5) / (row[`df${i}`] + 0.5)));
        }
        const norm = k1 * (1 - b + b * row.len / avgLength);
        const score = index.reduce((sum, i) => {
          const tf = row[`c${i}`] / termLengths[i];
          return sum + idf![i] * tf * (k1 + 1) / (tf + norm);
        }, 0);
        const item: RankedPrompt = { id: row.id, createdAt: epochMs(row.created_at_epoch), score };
        if (heap.length < topK) {
          heap.push(item);
          siftUp(heap.length - 1);
        } else if (isBetter(item, heap[0])) {
          heap[0] = item;
          siftDown(0);
        }
      }
      return heap.sort((x, y) => y.score - x.score || y.createdAt - x.createdAt || y.id - x.id);
    };

    const run = (): UserPromptSearchResult[] => {
      let top = collectTopK('AND');
      if (top.length === 0 && terms.length >= SessionSearch.MIN_ANY_TERM_TOKENS) {
        top = collectTopK('OR');
      }
      const ranked = top.slice(safeOffset, safeOffset + safeLimit);
      if (ranked.length === 0) return [];

      const byId = new Map((this.db.prepare(`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        WHERE up.id IN (${ranked.map(() => '?').join(', ')})
      `).all(...ranked.map(row => row.id)) as UserPromptSearchResult[]).map(row => [row.id, row]));
      return ranked.flatMap(row => byId.get(row.id) ?? []);
    };

    if (this.db.inTransaction) return run();
    this.db.exec('BEGIN');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
