import type { JsonObject, JsonValue, PostgresQueryable } from './utils.js';
import {
  assertProjectOwnership,
  assertSessionOwnership,
  canonicalJson,
  deterministicKey,
  newId,
  queryOne,
  toEpoch,
  toJsonObject
} from './utils.js';
import { normalizePlatformSourceOrNull } from '../../shared/platform-source.js';
import { embedQueryIfAvailable } from '../../server/embeddings/local-embedder.js';
import { hasObservationEmbeddings } from './schema.js';
import { sanitizePostgresContent } from './content-privacy.js';

export type ObservationSourceType = 'agent_event' | 'session_summary' | 'observation_reindex' | 'manual';

export interface PostgresObservation {
  id: string;
  projectId: string;
  teamId: string;
  serverSessionId: string | null;
  contentSessionId?: string | null;
  platformSource?: string | null;
  kind: string;
  content: string;
  generationKey: string | null;
  metadata: JsonObject;
  embedding: JsonValue | null;
  createdByJobId: string | null;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}

export interface PostgresObservationSource {
  id: string;
  observationId: string;
  agentEventId: string | null;
  generationJobId: string | null;
  sourceType: ObservationSourceType;
  sourceId: string;
  metadata: JsonObject;
  createdAtEpoch: number;
}

interface ObservationRow {
  id: string;
  project_id: string;
  team_id: string;
  server_session_id: string | null;
  content_session_id?: string | null;
  platform_source?: string | null;
  kind: string;
  content: string;
  generation_key: string | null;
  metadata: unknown;
  embedding: unknown | null;
  created_by_job_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ObservationSourceRow {
  id: string;
  observation_id: string;
  agent_event_id: string | null;
  generation_job_id: string | null;
  source_type: ObservationSourceType;
  source_id: string;
  metadata: unknown;
  created_at: Date;
}

export function usesWebsearchSyntax(query: string): boolean {
  return /"|(^|\s)-\S|(^|\s)or(\s|$)/i.test(query);
}

// Code-point ranges of the scripts the english text-search parser cannot
// segment: it keeps a whole run of these as one lexeme, so a term inside the
// run can never match by tsquery. Han, kana and Hangul, Thai/Lao, Myanmar,
// Khmer and Bopomofo, with their compatibility blocks. The Hangul jamo blocks
// are included so decomposed Korean (NFD, as some editors and filesystems
// write it) takes the substring path too.
const UNSEGMENTED_SCRIPT_RANGES =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF\\u1100-\\u11FF\\uA960-\\uA97F\\uD7B0-\\uD7FF';
const UNSEGMENTED_SCRIPT = new RegExp(`[${UNSEGMENTED_SCRIPT_RANGES}]`, 'u');

// A query token as the server SQLite read (MemoryItemsRepository.search) splits
// one: a run of letters, numbers, symbols and underscore, with combining marks
// allowed inside it.
const SEARCH_TOKEN = /[\p{L}\p{N}\p{S}_][\p{L}\p{N}\p{M}\p{S}_]*/gu;
const SEARCH_WORD_BREAK = /[^\p{L}\p{N}\p{M}_]+/u;

/** One term of a keyword query, classified the way the search predicate needs it. */
export interface PostgresSearchTerm {
  /** The token as written in the query. */
  literal: string;
  /** Its word forms for websearch_to_tsquery; '' when it holds no word characters. */
  words: string;
  /** Whether it is written in a script the tsvector parser cannot segment. */
  substring: boolean;
}

/**
 * Split a keyword query into the deduplicated terms, in query order, that the
 * search predicate ANDs. Mirrors the server SQLite read's tokenization.
 */
export function searchQueryTerms(query: string): PostgresSearchTerm[] {
  const terms: PostgresSearchTerm[] = [];
  const seen = new Set<string>();
  for (const [literal] of query.matchAll(SEARCH_TOKEN)) {
    if (seen.has(literal)) continue;
    seen.add(literal);
    terms.push({
      literal,
      words: literal.split(SEARCH_WORD_BREAK).filter(Boolean).join(' '),
      substring: UNSEGMENTED_SCRIPT.test(literal)
    });
  }
  return terms;
}

// A bound ILIKE pattern. The backslash is the ESCAPE character, so it is a
// literal any time the term itself holds one.
function likePattern(literal: string): string {
  return `%${literal.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * The keyword predicate for a query holding unsegmented-script terms, bound
 * from $firstParam on, with every parameter position in `params`.
 *
 * Each term is one group and the groups are ANDed, as the server SQLite read
 * ANDs its per-term conditions. A script term matches either as a
 * case-insensitive literal substring of `content` (the only way to find a term
 * inside a run the parser keeps whole) or through the tsquery lexemes the term
 * still produces. Every other term keeps its plain tsquery, except that a term
 * the parser reduces to nothing (an English stop word such as "the") adds no
 * condition instead of an always-false one, matching how
 * websearch_to_tsquery drops it from the whole-query form. A term with no word
 * characters (punctuation only) contributes nothing, as before.
 */
export function buildSubstringSearchSql(
  terms: PostgresSearchTerm[],
  firstParam: number
): { predicate: string; params: string[] } {
  const params: string[] = [];
  const groups: string[] = [];
  for (const term of terms) {
    const clauses: string[] = [];
    if (term.substring) {
      clauses.push(`observations.content ILIKE $${firstParam + params.length} ESCAPE '\\'`);
      params.push(likePattern(term.literal));
    }
    if (term.words) {
      const param = `$${firstParam + params.length}`;
      const tsquery = `websearch_to_tsquery('english', ${param})`;
      if (term.substring) {
        clauses.push(`observations.content_search @@ ${tsquery}`);
      } else {
        // An English stop word yields an empty tsquery, which matches nothing;
        // the whole-query parser would have dropped it instead.
        clauses.push(`(numnode(${tsquery}) = 0 OR observations.content_search @@ ${tsquery})`);
      }
      params.push(term.words);
    }
    if (clauses.length > 0) {
      groups.push(`(${clauses.join(' OR ')})`);
    }
  }
  return { predicate: groups.join(' AND '), params };
}

export class PostgresObservationRepository {
  constructor(private client: PostgresQueryable) {}

  async create(input: {
    id?: string;
    projectId: string;
    teamId: string;
    serverSessionId?: string | null;
    kind?: string;
    content: string;
    generationKey?: string | null;
    metadata?: JsonObject;
    embedding?: JsonValue | null;
    createdByJobId?: string | null;
    /** Derive a generated note's key from its final sanitized content. */
    parsedObservationIndex?: number;
    createdAt?: Date | null;
  }): Promise<PostgresObservation> {
    await assertProjectOwnership(this.client, input.projectId, input.teamId);
    if (input.serverSessionId) {
      await assertSessionOwnership(this.client, input.serverSessionId, input.projectId, input.teamId);
    }
    if (input.createdByJobId) {
      await assertJobOwnership(this.client, input.createdByJobId, input.projectId, input.teamId);
    }

    const sanitized = sanitizePostgresContent({ content: input.content, metadata: input.metadata ?? {} });
    if (input.parsedObservationIndex !== undefined && !input.createdByJobId) {
      throw new Error('parsedObservationIndex requires createdByJobId');
    }
    const generationKey = input.parsedObservationIndex === undefined
      ? input.generationKey ?? null
      : buildObservationGenerationKey({
        generationJobId: input.createdByJobId!,
        parsedObservationIndex: input.parsedObservationIndex,
        content: sanitized.content,
      });
    const row = await queryOne<ObservationRow>(
      this.client,
      `
        INSERT INTO observations (
          id, project_id, team_id, server_session_id, kind, content,
          generation_key, metadata, embedding, created_by_job_id, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10,
                COALESCE($11::timestamptz, now()), COALESCE($11::timestamptz, now()))
        ON CONFLICT (team_id, project_id, generation_key) WHERE generation_key IS NOT NULL DO UPDATE SET
          updated_at = observations.updated_at
        RETURNING *
      `,
      [
        input.id ?? newId(),
        input.projectId,
        input.teamId,
        input.serverSessionId ?? null,
        input.kind ?? 'observation',
        sanitized.content,
        generationKey,
        JSON.stringify(sanitized.metadata),
        input.embedding == null ? null : JSON.stringify(input.embedding),
        input.createdByJobId ?? null,
        input.createdAt ? input.createdAt.toISOString() : null
      ]
    );
    return mapObservationRow(row!);
  }

  async getByIdForScope(input: {
    id: string;
    projectId: string | null;
    teamId: string;
  }): Promise<PostgresObservation | null> {
    const row = await queryOne<ObservationRow>(
      this.client,
      'SELECT * FROM observations WHERE id = $1 AND ($2::text IS NULL OR project_id = $2) AND team_id = $3',
      [input.id, input.projectId, input.teamId]
    );
    return row ? mapObservationRow(row) : null;
  }

  async reindexForScope(input: {
    id: string;
    projectId: string;
    teamId: string;
  }): Promise<boolean> {
    const row = await queryOne<{ id: string }>(
      this.client,
      `UPDATE observations SET content = content
       WHERE id = $1 AND project_id = $2 AND team_id = $3
       RETURNING id`,
      [input.id, input.projectId, input.teamId]
    );
    return row !== null;
  }

  async listByProject(input: {
    projectId: string;
    teamId: string;
    serverSessionId?: string | null;
    limit?: number;
  }): Promise<PostgresObservation[]> {
    const result = await this.client.query<ObservationRow>(
      `
        SELECT * FROM observations
        WHERE project_id = $1
          AND team_id = $2
          AND ($3::text IS NULL OR server_session_id = $3)
        ORDER BY created_at DESC
        LIMIT $4
      `,
      [input.projectId, input.teamId, input.serverSessionId ?? null, input.limit ?? 100]
    );
    return result.rows.map(mapObservationRow);
  }

  async search(input: ObservationSearchInput): Promise<PostgresObservation[]> {
    const query = input.query && input.query.trim().length > 0 ? input.query : null;
    const byWords = await this.searchByWords(input, query);
    if (!query || input.queryEmbedding === null) return byWords;
    // Every caller (REST search and context, the MCP tools) gets meaning the same way.
    // Without an embedder this returns at once, before any extra query.
    const queryEmbedding = input.queryEmbedding ?? await embedQueryIfAvailable(query);
    if (!queryEmbedding || !(await hasObservationEmbeddings(this.client))) return byWords;
    const byMeaning = await this.searchByMeaning(input, queryEmbedding);
    return fuseRankings([byWords, byMeaning], input.limit ?? 20);
  }

  async countBranches(input: ObservationSearchInput & { branch?: string | null }): Promise<{ onBranch: number; onProject: number }> {
    const values: unknown[] = [input.projectId, input.teamId, normalizePlatformSourceOrNull(input.platformSource),
      input.folderProjects?.length ? input.folderProjects : null, input.excludeSubagents === true, input.branch ?? null];
    const modeFilters = observationModeFilters(input, values);
    const result = await this.client.query<{ on_project: string; on_branch: string }>(
      `
        SELECT
          count(*) AS on_project,
          count(*) FILTER (WHERE $6::text IS NOT NULL AND observations.metadata->>'branch' = $6) AS on_branch
        FROM observations
        LEFT JOIN server_sessions
          ON server_sessions.id = observations.server_session_id
          AND server_sessions.project_id = observations.project_id
          AND server_sessions.team_id = observations.team_id
        WHERE ($1::text IS NULL OR observations.project_id = $1)
          AND observations.team_id = $2
          AND observations.kind <> 'summary'
          ${modeFilters}
          AND (
            $4::text[] IS NULL
            OR lower((observations.metadata->>'project') COLLATE "C") = ANY(
              SELECT lower(folder COLLATE "C") FROM unnest($4::text[]) AS folder
            )
          )
          AND (
            NOT $5::boolean
            OR NOT EXISTS (
              SELECT 1
              FROM observation_sources
              INNER JOIN agent_events
                ON agent_events.id = observation_sources.agent_event_id
                AND agent_events.project_id = observations.project_id
                AND agent_events.team_id = observations.team_id
              WHERE observation_sources.observation_id = observations.id
                AND observation_sources.source_type = 'agent_event'
                AND COALESCE(agent_events.payload->>'agentId', '') <> ''
                AND COALESCE(agent_events.payload->>'agentType', '') <> ''
            )
          )
          AND (
            $3::text IS NULL
            OR server_sessions.platform_source = $3
            OR (observations.server_session_id IS NULL AND observations.metadata->>'platformSource' = $3)
            OR (
              observations.server_session_id IS NULL
              AND EXISTS (
                SELECT 1
                FROM observation_sources
                INNER JOIN agent_events
                  ON agent_events.id = observation_sources.agent_event_id
                  AND agent_events.project_id = observations.project_id
                  AND agent_events.team_id = observations.team_id
                WHERE observation_sources.observation_id = observations.id
                  AND observation_sources.source_type = 'agent_event'
                  AND agent_events.platform_source = $3
              )
            )
          )
      `,
      values
    );
    const row = result.rows[0];
    return { onBranch: Number(row?.on_branch ?? 0), onProject: Number(row?.on_project ?? 0) };
  }

  private filterValues(input: ObservationSearchInput): unknown[] {
    return [
      input.projectId,
      input.teamId,
      null,
      input.limit ?? 20,
      normalizePlatformSourceOrNull(input.platformSource),
      input.folderProjects && input.folderProjects.length > 0 ? input.folderProjects : null,
      input.excludeSubagents === true,
      input.summary ?? null,
      input.since ?? null,
      input.until ?? null,
      input.untilExclusive === true,
      input.offset ?? 0,
    ];
  }

  private async searchByWords(input: ObservationSearchInput, query: string | null): Promise<PostgresObservation[]> {
    const values = this.filterValues(input);
    values[2] = query;
    const modeFilters = observationModeFilters(input, values);
    const terms = query !== null && !usesWebsearchSyntax(query) ? searchQueryTerms(query) : [];
    const built = terms.some(term => term.substring)
      ? buildSubstringSearchSql(terms, values.length + 1)
      : null;
    const substringSearch = built && built.predicate.length > 0 ? built : null;
    values.push(...(substringSearch?.params ?? []));
    const keywordPredicate = substringSearch
      ? `(${substringSearch.predicate})`
      : "($3::text IS NULL OR observations.content_search @@ websearch_to_tsquery('english', $3))";
    const keywordOrder = substringSearch
      ? `CASE WHEN $3::text IS NULL THEN observations.created_at END DESC,
          observations.updated_at DESC`
      : `CASE WHEN $3::text IS NULL THEN observations.created_at END DESC,
          ts_rank(observations.content_search, websearch_to_tsquery('english', $3)) DESC,
          CASE WHEN $3::text IS NOT NULL THEN observations.updated_at END DESC`;
    const result = await this.client.query<ObservationRow>(
      `
        SELECT observations.*,
          COALESCE(NULLIF(server_sessions.content_session_id, ''), server_sessions.external_session_id) AS content_session_id,
          server_sessions.platform_source AS platform_source
        FROM observations
        LEFT JOIN server_sessions
          ON server_sessions.id = observations.server_session_id
          AND server_sessions.project_id = observations.project_id
          AND server_sessions.team_id = observations.team_id
        WHERE ($1::text IS NULL OR observations.project_id = $1)
          AND observations.team_id = $2
          AND ($8::boolean IS NULL OR (observations.kind = 'summary') = $8)
          ${modeFilters}
          AND ${keywordPredicate}
          AND ($9::timestamptz IS NULL OR observations.created_at >= $9::timestamptz)
          AND ($10::timestamptz IS NULL OR CASE WHEN $11::boolean
            THEN observations.created_at < $10::timestamptz
            ELSE observations.created_at <= $10::timestamptz END)
          AND (
            $6::text[] IS NULL
            OR lower((observations.metadata->>'project') COLLATE "C") = ANY(
              SELECT lower(folder COLLATE "C") FROM unnest($6::text[]) AS folder
            )
          )
          AND (
            NOT $7::boolean
            OR NOT EXISTS (
              SELECT 1
              FROM observation_sources
              INNER JOIN agent_events
                ON agent_events.id = observation_sources.agent_event_id
                AND agent_events.project_id = observations.project_id
                AND agent_events.team_id = observations.team_id
              WHERE observation_sources.observation_id = observations.id
                AND observation_sources.source_type = 'agent_event'
                AND COALESCE(agent_events.payload->>'agentId', '') <> ''
                AND COALESCE(agent_events.payload->>'agentType', '') <> ''
            )
          )
          AND (
            $5::text IS NULL
            OR server_sessions.platform_source = $5
            OR (observations.server_session_id IS NULL AND observations.metadata->>'platformSource' = $5)
            OR (
              observations.server_session_id IS NULL
              AND EXISTS (
                SELECT 1
                FROM observation_sources
                INNER JOIN agent_events
                  ON agent_events.id = observation_sources.agent_event_id
                  AND agent_events.project_id = observations.project_id
                  AND agent_events.team_id = observations.team_id
                WHERE observation_sources.observation_id = observations.id
                  AND observation_sources.source_type = 'agent_event'
                  AND agent_events.platform_source = $5
              )
            )
          )
        ORDER BY
          ${keywordOrder},
          observations.id DESC
        LIMIT $4
        OFFSET $12
      `,
      values
    );
    return result.rows.map(mapObservationRow);
  }

  /** Notes whose meaning is close to the query, with the same filters as the word search. */
  private async searchByMeaning(input: ObservationSearchInput, queryEmbedding: number[]): Promise<PostgresObservation[]> {
    const values = this.filterValues(input);
    values.push(toVectorLiteral(queryEmbedding), 1 - MEANING_SEARCH_MIN_SIMILARITY);
    const modeFilters = observationModeFilters(input, values);
    const result = await this.client.query<ObservationRow>(
      `
        SELECT observations.*,
          COALESCE(NULLIF(server_sessions.content_session_id, ''), server_sessions.external_session_id) AS content_session_id,
          server_sessions.platform_source AS platform_source
        FROM observations
        INNER JOIN observation_embeddings
          ON observation_embeddings.observation_id = observations.id
        LEFT JOIN server_sessions
          ON server_sessions.id = observations.server_session_id
          AND server_sessions.project_id = observations.project_id
          AND server_sessions.team_id = observations.team_id
        WHERE ($1::text IS NULL OR observations.project_id = $1)
          AND observations.team_id = $2
          AND ($8::boolean IS NULL OR (observations.kind = 'summary') = $8)
          ${modeFilters}
          AND ($9::timestamptz IS NULL OR observations.created_at >= $9::timestamptz)
          AND ($10::timestamptz IS NULL OR CASE WHEN $11::boolean
            THEN observations.created_at < $10::timestamptz
            ELSE observations.created_at <= $10::timestamptz END)
          AND (
            $6::text[] IS NULL
            OR lower((observations.metadata->>'project') COLLATE "C") = ANY(
              SELECT lower(folder COLLATE "C") FROM unnest($6::text[]) AS folder
            )
          )
          AND (
            NOT $7::boolean
            OR NOT EXISTS (
              SELECT 1
              FROM observation_sources
              INNER JOIN agent_events
                ON agent_events.id = observation_sources.agent_event_id
                AND agent_events.project_id = observations.project_id
                AND agent_events.team_id = observations.team_id
              WHERE observation_sources.observation_id = observations.id
                AND observation_sources.source_type = 'agent_event'
                AND COALESCE(agent_events.payload->>'agentId', '') <> ''
                AND COALESCE(agent_events.payload->>'agentType', '') <> ''
            )
          )
          AND (
            $5::text IS NULL
            OR server_sessions.platform_source = $5
            OR (observations.server_session_id IS NULL AND observations.metadata->>'platformSource' = $5)
            OR (
              observations.server_session_id IS NULL
              AND EXISTS (
                SELECT 1
                FROM observation_sources
                INNER JOIN agent_events
                  ON agent_events.id = observation_sources.agent_event_id
                  AND agent_events.project_id = observations.project_id
                  AND agent_events.team_id = observations.team_id
                WHERE observation_sources.observation_id = observations.id
                  AND observation_sources.source_type = 'agent_event'
                  AND agent_events.platform_source = $5
              )
            )
          )
          AND $3::text IS NULL
          AND (observation_embeddings.embedding OPERATOR(public.<=>) $13::public.vector) <= $14::float8
        ORDER BY
          observation_embeddings.embedding OPERATOR(public.<=>) $13::public.vector ASC,
          observations.updated_at DESC,
          observations.id DESC
        LIMIT $4
        OFFSET $12
      `,
      values
    );
    return result.rows.map(mapObservationRow);
  }
}

function observationModeFilters(input: ObservationSearchInput, values: unknown[]): string {
  const clauses: string[] = [];
  if (input.observationTypes != null) {
    values.push(input.observationTypes);
    clauses.push(`observations.kind = ANY($${values.length}::text[])`);
  }
  if (input.concepts != null) {
    values.push(input.concepts);
    clauses.push(`(jsonb_typeof(observations.metadata->'concepts') = 'array'
      AND observations.metadata->'concepts' ?| $${values.length}::text[])`);
  }
  return clauses.length ? `AND (observations.kind = 'summary' OR (${clauses.join(' AND ')}))` : '';
}

export interface ObservationSearchInput {
  /** Null searches every project in teamId; callers must apply credential project limits first. */
  projectId: string | null;
  teamId: string;
  query?: string | null;
  limit?: number;
  platformSource?: string | null;
  observationTypes?: string[] | null;
  concepts?: string[] | null;
  folderProjects?: string[] | null;
  excludeSubagents?: boolean;
  summary?: boolean;
  /** Validated ISO bounds on creation time, applied before ranking and limiting. */
  since?: string;
  until?: string;
  untilExclusive?: boolean;
  /** Used by recent (no query); search by relevance does not expose paging. */
  offset?: number;
  /** The query's vector. Left out, it is computed when search by meaning is available; null turns it off. */
  queryEmbedding?: number[] | null;
}

/** Cosine similarity a note needs to count as a match by meaning (all-MiniLM-L6-v2). */
export const MEANING_SEARCH_MIN_SIMILARITY = 0.3;

export function toVectorLiteral(values: number[]): string {
  return `[${values.map(value => (Number.isFinite(value) ? value : 0)).join(',')}]`;
}

/** Reciprocal rank fusion: a note high in either list ranks high; one in both ranks higher. */
export function fuseRankings(rankings: PostgresObservation[][], limit: number): PostgresObservation[] {
  const scores = new Map<string, { observation: PostgresObservation; score: number }>();
  for (const ranking of rankings) {
    ranking.forEach((observation, index) => {
      const entry = scores.get(observation.id) ?? { observation, score: 0 };
      entry.score += 1 / (60 + index + 1);
      scores.set(observation.id, entry);
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score || b.observation.updatedAtEpoch - a.observation.updatedAtEpoch)
    .slice(0, limit)
    .map(entry => entry.observation);
}

export class PostgresObservationSourcesRepository {
  constructor(private client: PostgresQueryable) {}

  async addSource(input: {
    id?: string;
    observationId: string;
    projectId: string;
    teamId: string;
    sourceType: ObservationSourceType;
    sourceId: string;
    agentEventId?: string | null;
    generationJobId?: string | null;
    metadata?: JsonObject;
  }): Promise<PostgresObservationSource> {
    const observation = await queryOne<{ id: string }>(
      this.client,
      'SELECT id FROM observations WHERE id = $1 AND project_id = $2 AND team_id = $3',
      [input.observationId, input.projectId, input.teamId]
    );
    if (!observation) {
      throw new Error('observation_id does not exist');
    }

    const agentEventId = input.sourceType === 'agent_event'
      ? input.agentEventId ?? input.sourceId
      : null;

    if (input.sourceType === 'agent_event') {
      if (agentEventId !== input.sourceId) {
        throw new Error('agent_event source_id must equal agent_event_id');
      }
      await assertAgentEventOwnership(this.client, input.sourceId, input.projectId, input.teamId);
    } else if (input.sourceType === 'session_summary' && !input.generationJobId) {
      await assertSessionOwnership(this.client, input.sourceId, input.projectId, input.teamId);
    } else if (input.sourceType === 'observation_reindex' && !input.generationJobId) {
      await assertObservationOwnership(this.client, input.sourceId, input.projectId, input.teamId);
    }
    if (input.generationJobId) {
      await assertGenerationJobMatchesSource(this.client, {
        generationJobId: input.generationJobId,
        projectId: input.projectId,
        teamId: input.teamId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        agentEventId
      });
    }

    const row = await queryOne<ObservationSourceRow>(
      this.client,
      `
        INSERT INTO observation_sources (
          id, observation_id, agent_event_id, generation_job_id,
          source_type, source_id, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        ON CONFLICT (observation_id, source_type, source_id) DO UPDATE SET
          metadata = observation_sources.metadata || excluded.metadata
        RETURNING *
      `,
      [
        input.id ?? newId(),
        input.observationId,
        agentEventId,
        input.generationJobId ?? null,
        input.sourceType,
        input.sourceId,
        JSON.stringify(input.metadata ?? {})
      ]
    );
    return mapObservationSourceRow(row!);
  }

  async listByObservationForScope(input: {
    observationId: string;
    projectId: string;
    teamId: string;
  }): Promise<PostgresObservationSource[]> {
    const result = await this.client.query<ObservationSourceRow>(
      `
        SELECT observation_sources.*
        FROM observation_sources
        INNER JOIN observations
          ON observations.id = observation_sources.observation_id
        WHERE observation_sources.observation_id = $1
          AND observations.project_id = $2
          AND observations.team_id = $3
        ORDER BY observation_sources.created_at ASC
      `,
      [input.observationId, input.projectId, input.teamId]
    );
    return result.rows.map(mapObservationSourceRow);
  }
}

export function buildObservationGenerationKey(input: {
  generationJobId: string;
  parsedObservationIndex: number;
  content: string;
}): string {
  return `generation:v1:${input.generationJobId}:${input.parsedObservationIndex}:${deterministicKey([
    canonicalJson(input.content.trim())
  ])}`;
}

async function assertJobOwnership(
  client: PostgresQueryable,
  generationJobId: string,
  projectId: string,
  teamId: string
): Promise<void> {
  const row = await queryOne<{ id: string }>(
    client,
    'SELECT id FROM observation_generation_jobs WHERE id = $1 AND project_id = $2 AND team_id = $3',
    [generationJobId, projectId, teamId]
  );
  if (!row) {
    throw new Error('generation_job_id must belong to project_id and team_id');
  }
}

async function assertGenerationJobMatchesSource(
  client: PostgresQueryable,
  input: {
    generationJobId: string;
    projectId: string;
    teamId: string;
    sourceType: ObservationSourceType;
    sourceId: string;
    agentEventId: string | null;
  }
): Promise<void> {
  if (input.sourceType === 'manual') {
    throw new Error('manual observation sources cannot be linked to a generation_job_id');
  }

  const row = await queryOne<{
    id: string;
    source_type: string;
    source_id: string;
    agent_event_id: string | null;
  }>(
    client,
    `
      SELECT id, source_type, source_id, agent_event_id
      FROM observation_generation_jobs
      WHERE id = $1 AND project_id = $2 AND team_id = $3
    `,
    [input.generationJobId, input.projectId, input.teamId]
  );
  if (!row) {
    throw new Error('generation_job_id must belong to project_id and team_id');
  }
  if (row.source_type !== input.sourceType || row.source_id !== input.sourceId) {
    throw new Error('generation_job_id source model must match observation source');
  }
  if (input.sourceType === 'agent_event' && row.agent_event_id !== input.agentEventId) {
    throw new Error('generation_job_id agent_event_id must match observation source');
  }
}

async function assertAgentEventOwnership(
  client: PostgresQueryable,
  agentEventId: string,
  projectId: string,
  teamId: string
): Promise<void> {
  const row = await queryOne<{ id: string }>(
    client,
    'SELECT id FROM agent_events WHERE id = $1 AND project_id = $2 AND team_id = $3',
    [agentEventId, projectId, teamId]
  );
  if (!row) {
    throw new Error('agent_event_id must belong to project_id and team_id');
  }
}

async function assertObservationOwnership(
  client: PostgresQueryable,
  observationId: string,
  projectId: string,
  teamId: string
): Promise<void> {
  const row = await queryOne<{ id: string }>(
    client,
    'SELECT id FROM observations WHERE id = $1 AND project_id = $2 AND team_id = $3',
    [observationId, projectId, teamId]
  );
  if (!row) {
    throw new Error('observation_reindex source_id must belong to project_id and team_id');
  }
}

function mapObservationRow(row: ObservationRow): PostgresObservation {
  return {
    id: row.id,
    projectId: row.project_id,
    teamId: row.team_id,
    serverSessionId: row.server_session_id,
    ...(row.content_session_id !== undefined ? { contentSessionId: row.content_session_id } : {}),
    ...(row.platform_source !== undefined ? { platformSource: row.platform_source } : {}),
    kind: row.kind,
    content: row.content,
    generationKey: row.generation_key,
    metadata: toJsonObject(row.metadata),
    embedding: row.embedding,
    createdByJobId: row.created_by_job_id,
    createdAtEpoch: toEpoch(row.created_at),
    updatedAtEpoch: toEpoch(row.updated_at)
  };
}

function mapObservationSourceRow(row: ObservationSourceRow): PostgresObservationSource {
  return {
    id: row.id,
    observationId: row.observation_id,
    agentEventId: row.agent_event_id,
    generationJobId: row.generation_job_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    metadata: toJsonObject(row.metadata),
    createdAtEpoch: toEpoch(row.created_at)
  };
}
