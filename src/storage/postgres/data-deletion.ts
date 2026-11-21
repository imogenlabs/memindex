import type { PostgresPool } from './pool.js';
import { withPostgresTransaction } from './pool.js';

export interface PurgeCounts {
  observations: number;
  agentEvents: number;
  sessions: number;
  jobs: number;
}

export class PostgresDataDeletionRepository {
  constructor(private readonly pool: PostgresPool) {}

  async deleteObservation(input: { id: string; projectId: string; teamId: string }): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM observations WHERE id = $1 AND project_id = $2 AND team_id = $3`,
      [input.id, input.projectId, input.teamId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async purgeProjectMemory(input: { projectId: string; teamId: string }): Promise<PurgeCounts> {
    const { projectId, teamId } = input;
    return withPostgresTransaction(this.pool, async (client) => {
      const del = async (table: string): Promise<number> => {
        const res = await client.query(
          `DELETE FROM ${table} WHERE project_id = $1 AND team_id = $2`,
          [projectId, teamId],
        );
        return res.rowCount ?? 0;
      };
      // Generation holds its job row while committing observations. Wait for
      // that transaction before sweeping memory so its new rows are removed too.
      const jobs = await del('observation_generation_jobs');
      const observations = await del('observations');
      const agentEvents = await del('agent_events');
      const sessions = await del('server_sessions');
      return { observations, agentEvents, sessions, jobs };
    });
  }
}
