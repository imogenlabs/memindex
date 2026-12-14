import { randomBytes } from 'node:crypto';
import { ProgressiveSearch, MemoryProgressiveCursorStore, projectMemoryContent, isMemoryDetailCandidate, type ProgressiveSearchInput, type MemoryIndexRow, type MemoryDetail } from '../../shared/progressive-search.js';
import type { SearchManager } from './SearchManager.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { SEARCH_CONSTANTS } from './search/types.js';
import { logger } from '../../utils/logger.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { epochMs } from '../../shared/epoch-ms.js';

type StoredRow = {
  id: number; project: string; title?: string | null; request?: string | null;
  prompt_text?: string; type?: string; created_at_epoch?: number;
  subtitle?: string | null; narrative?: string | null; facts?: string | null; concepts?: string | null;
  files_read?: string | null; files_modified?: string | null; investigated?: string | null; learned?: string | null;
  completed?: string | null; next_steps?: string | null; notes?: string | null;
};

function indexRow(row: StoredRow, kind: MemoryIndexRow['kind']): MemoryIndexRow {
  return {
    id: kind === 'summary' ? `S${row.id}` : kind === 'prompt' ? `P${row.id}` : String(row.id),
    kind,
    project: row.project,
    title: row.title ?? row.request ?? row.prompt_text?.slice(0, 160) ?? 'Untitled',
    createdAt: row.created_at_epoch ?? null,
    type: row.type ?? null,
  };
}

export class ProgressiveMemorySearch {
  private readonly secret = randomBytes(32);
  private readonly cursorStore = new MemoryProgressiveCursorStore();

  constructor(private readonly searchManager: SearchManager, private readonly store: SessionStore) {}

  async run(input: ProgressiveSearchInput, scope = 'worker/global', projects?: string[] | string, platformSource?: string) {
    const source = platformSource ? normalizePlatformSource(platformSource) : undefined;
    const platformScope = source ? `${scope}/platform/${source}` : scope;
    const result = await new ProgressiveSearch({
      search: async ({ query, project, limit }) => {
        // Rerank the complete candidate window before trimming the index.
        const candidateLimit = Math.max(limit, SEARCH_CONSTANTS.CHROMA_BATCH_SIZE);
        const result = await this.searchManager.search({ query, project, projects, platformSource: source, limit: candidateLimit, format: 'json' });
        const terms = [...new Set(query.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
        const categories: Array<[MemoryIndexRow['kind'], StoredRow[]]> = [
          ['observation', result.observations], ['summary', result.sessions], ['prompt', result.prompts],
        ];
        return categories.flatMap(([kind, rows]) => rows.map((stored, position) => {
          const row = indexRow(stored, kind);
          const titleWords = new Set(row.title.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
          const score = terms.filter(term => titleWords.has(term)).length;
          return { row, position, score, fetchableMatch: isMemoryDetailCandidate(row, query) };
        })).sort((a, b) => Number(b.fetchableMatch) - Number(a.fetchableMatch) || b.score - a.score || a.position - b.position)
          .slice(0, limit).map(candidate => candidate.row);
      },
      timeline: async ({ anchor, depthBefore, depthAfter }) => this.timeline(anchor, depthBefore, depthAfter, source),
      fetch: async refs => this.fetch(refs, source),
    }, { secret: this.secret, scope: platformScope, cursorStore: this.cursorStore }).run(input);
    logger.debug('SEARCH', 'Progressive memory search completed', {
      mode: result.mode, step: result.step, indexCount: result.index.length,
      detailCount: result.observations.length, complete: result.complete,
    });
    return result;
  }

  private timeline(anchor: MemoryIndexRow, before: number, after: number, platformSource?: string): MemoryIndexRow[] {
    if (anchor.createdAt === null) return [anchor];
    const epoch = epochMs(anchor.createdAt);
    const anchorScale: 1 | 1000 = anchor.createdAt < 1000000000000 ? 1000 : 1;
    const numericId = Number(anchor.id.replace(/^[SP]/, ''));
    const sourceClause = (table: 'observations' | 'session_summaries') => platformSource
      ? `AND COALESCE((SELECT NULLIF(platform_source, '') FROM sdk_sessions WHERE sdk_sessions.memory_session_id = ${table}.memory_session_id), '${DEFAULT_PLATFORM_SOURCE}') = ?`
      : '';
    const promptSourceClause = platformSource ? `AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?` : '';
    const sourceParams = platformSource ? [platformSource] : [];

    // Bound each arm before merging candidates. SQLite needs a subquery wrapper
    // to keep an arm's ORDER BY and LIMIT inside the UNION ALL.
    type TimelineRow = StoredRow & { kind: MemoryIndexRow['kind']; created_at_epoch: number };
    const queryUnit = (comparison: '<' | '>', order: 'ASC' | 'DESC', limit: number, scale: 1 | 1000) => {
      const boundEpoch = scale === anchorScale ? anchor.createdAt! : epoch / scale;
      return this.store.db.prepare(`
      WITH memory_index AS (
        SELECT * FROM (
          SELECT id, project, title, type, created_at_epoch, 'observation' AS kind FROM observations
          WHERE project COLLATE NOCASE = ? ${sourceClause('observations')} AND created_at_epoch ${scale === 1000 ? '<' : '>='} 1000000000000
            AND (created_at_epoch, 'observation', id) ${comparison} (?, ?, ?)
          ORDER BY created_at_epoch ${order}, id ${order} LIMIT ?
        )
        UNION ALL
        SELECT * FROM (
          SELECT id, project, request AS title, NULL AS type, created_at_epoch, 'summary' AS kind FROM session_summaries
          WHERE project COLLATE NOCASE = ? ${sourceClause('session_summaries')} AND created_at_epoch ${scale === 1000 ? '<' : '>='} 1000000000000
            AND (created_at_epoch, 'summary', id) ${comparison} (?, ?, ?)
          ORDER BY created_at_epoch ${order}, id ${order} LIMIT ?
        )
        UNION ALL
        SELECT * FROM (
          SELECT up.id, s.project, substr(up.prompt_text, 1, 160) AS title, NULL AS type, up.created_at_epoch, 'prompt' AS kind
          FROM user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id
          WHERE s.project COLLATE NOCASE = ? ${promptSourceClause} AND up.created_at_epoch ${scale === 1000 ? '<' : '>='} 1000000000000
            AND (up.created_at_epoch, 'prompt', up.id) ${comparison} (?, ?, ?)
          ORDER BY up.created_at_epoch ${order}, up.id ${order} LIMIT ?
        )
      )
      SELECT * FROM memory_index
      ORDER BY created_at_epoch ${order}, kind ${order}, id ${order} LIMIT ?
    `).all(
        anchor.project, ...sourceParams, boundEpoch, anchor.kind, numericId, limit,
        anchor.project, ...sourceParams, boundEpoch, anchor.kind, numericId, limit,
        anchor.project, ...sourceParams, boundEpoch, anchor.kind, numericId, limit,
        limit,
      ) as TimelineRow[];
    };
    const query = (comparison: '<' | '>', order: 'ASC' | 'DESC', limit: number): TimelineRow[] => {
      if (limit === 0) return [];
      // Legacy seconds and current milliseconds each remain an indexed,
      // bounded window. Normalize only their small merged candidate set;
      // applying CASE to the column before LIMIT would sort the whole project.
      const direction = order === 'ASC' ? 1 : -1;
      return [...queryUnit(comparison, order, limit, 1), ...queryUnit(comparison, order, limit, 1000)]
        .sort((a, b) => direction * (epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch)
          || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || a.id - b.id))
        .slice(0, limit);
    };
    return [
      ...query('<', 'DESC', before).reverse().map(row => indexRow(row, row.kind)),
      anchor,
      ...query('>', 'ASC', after).map(row => indexRow(row, row.kind)),
    ];
  }

  private fetch(refs: MemoryIndexRow[], platformSource?: string): MemoryDetail[] {
    const observationIds = refs.filter(row => row.kind === 'observation').map(row => Number(row.id));
    const summaryIds = refs.filter(row => row.kind === 'summary').map(row => Number(row.id.slice(1)));
    const observations = observationIds.length ? this.store.getObservationsByIds(observationIds, { orderBy: 'relevance', limit: 5, platformSource }) : [];
    const summaries = summaryIds.length ? this.store.getSessionSummariesByIds(summaryIds, { orderBy: 'date_desc', limit: 5, platformSource }) : [];
    const found = new Map<string, StoredRow>([
      ...observations.map(row => [String(row.id), row] as [string, StoredRow]),
      ...summaries.map(row => [`S${row.id}`, row] as [string, StoredRow]),
    ]);
    return refs.flatMap(ref => {
      const row = found.get(ref.id);
      if (!row || row.project !== ref.project) return [];
      const projected = projectMemoryContent(row);
      return [{ ...ref, content: projected.text, truncated: projected.truncated }];
    });
  }
}
