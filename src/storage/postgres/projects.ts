import type { JsonObject, PostgresQueryable } from './utils.js';
import { newId, queryOne, toEpoch, toJsonObject } from './utils.js';

export interface PostgresProject {
  id: string;
  teamId: string;
  name: string;
  metadata: JsonObject;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}

interface ProjectRow {
  id: string;
  team_id: string;
  name: string;
  metadata: unknown;
  created_at: Date;
  updated_at: Date;
}

export class PostgresProjectsRepository {
  constructor(private client: PostgresQueryable) {}

  /** Call on a connected transaction, so the name lock covers both lookup and insert. */
  async findOrCreateByName(input: { teamId: string; name: string }): Promise<PostgresProject> {
    await this.client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [JSON.stringify(['hosted-project', input.teamId, input.name])]);
    const row = await queryOne<ProjectRow>(this.client,
      'SELECT * FROM projects WHERE team_id = $1 AND name = $2 ORDER BY created_at, id LIMIT 1',
      [input.teamId, input.name]);
    // Existing duplicate names keep their ids and key scopes. New named writes
    // all use this lock, rather than merging projects an owner may have scoped.
    return row ? mapProjectRow(row) : this.create(input);
  }

  /** Released hooks send their configured id plus local folder names for context. */
  async findForSessionContext(input: { teamId: string; sourceProjectId: string; name: string }): Promise<PostgresProject | null> {
    const row = await queryOne<ProjectRow>(this.client, `
      SELECT p.* FROM projects p JOIN projects source ON source.team_id = p.team_id
      WHERE p.team_id = $1 AND source.id = $2 AND p.name = $3
        AND (source.name = 'default' OR EXISTS (
          SELECT 1 FROM server_sessions s WHERE s.team_id = p.team_id AND s.project_id = p.id
            AND s.metadata->>'hostedSourceProjectId' = source.id))
      ORDER BY p.created_at, p.id LIMIT 1`, [input.teamId, input.sourceProjectId, input.name]);
    return row ? mapProjectRow(row) : null;
  }

  async create(input: {
    id?: string;
    teamId: string;
    name: string;
    metadata?: JsonObject;
  }): Promise<PostgresProject> {
    const id = input.id ?? newId();
    const row = await queryOne<ProjectRow>(
      this.client,
      `
        INSERT INTO projects (id, team_id, name, metadata)
        VALUES ($1, $2, $3, $4::jsonb)
        RETURNING *
      `,
      [id, input.teamId, input.name, JSON.stringify(input.metadata ?? {})]
    );
    return mapProjectRow(row!);
  }

  async listForScope(teamId: string, projectId: string | null = null): Promise<Array<{
    id: string; name: string; noteCount: number; lastActivity: string | null;
  }>> {
    const result = await this.client.query<{
      id: string; name: string; note_count: string; last_activity: Date | null;
    }>(
      `SELECT p.id, p.name, count(o.id) AS note_count, max(o.updated_at) AS last_activity
       FROM projects p
       LEFT JOIN observations o ON o.project_id = p.id AND o.team_id = p.team_id
       WHERE p.team_id = $1 AND ($2::text IS NULL OR p.id = $2)
       GROUP BY p.id, p.name
       ORDER BY p.name, p.created_at, p.id`,
      [teamId, projectId],
    );
    return result.rows.map(row => ({
      id: row.id, name: row.name, noteCount: Number(row.note_count),
      lastActivity: row.last_activity?.toISOString() ?? null,
    }));
  }

  async getByIdForTeam(id: string, teamId: string): Promise<PostgresProject | null> {
    const row = await queryOne<ProjectRow>(
      this.client,
      'SELECT * FROM projects WHERE id = $1 AND team_id = $2',
      [id, teamId]
    );
    return row ? mapProjectRow(row) : null;
  }
}

function mapProjectRow(row: ProjectRow): PostgresProject {
  return {
    id: row.id,
    teamId: row.team_id,
    name: row.name,
    metadata: toJsonObject(row.metadata),
    createdAtEpoch: toEpoch(row.created_at),
    updatedAtEpoch: toEpoch(row.updated_at)
  };
}
