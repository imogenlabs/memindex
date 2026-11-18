import type { PostgresPool } from '../../../src/storage/postgres/pool.js';

type Row = Record<string, any>;

export class TeamServerPoolFixture {
  tables: Record<string, Row[]> = {};
  statements: string[] = [];
  releases = 0;
  failInsert: string | null = null;
  failReindex = false;
  private snapshot: Record<string, Row[]> | null = null;
  private savepoints = new Map<string, Record<string, Row[]>>();
  readonly pool = {
    query: (sql: string, values?: unknown[]) => this.query(sql, values),
    connect: async () => ({
      query: (sql: string, values?: unknown[]) => this.query(sql, values),
      release: () => { this.releases++; },
    }),
  } as unknown as PostgresPool;

  constructor() {
    this.seed('projects', { id: 'project-a', team_id: 'team-a', name: 'Shared memory', metadata: {} });
    this.seed('server_sessions', {
      id: 'session-a', project_id: 'project-a', team_id: 'team-a', metadata: { project: 'checkout' },
      external_session_id: null, idempotency_key: null, content_session_id: 'content-a',
      agent_id: 'agent-a', agent_type: null, platform_source: 'claude-code',
      generation_status: 'idle', started_at: new Date(), ended_at: null, last_generated_at: null,
    });
  }

  rows(table: string): Row[] { return this.tables[table] ?? []; }

  seed(table: string, row: Row): Row {
    const stored = { created_at: new Date(), updated_at: new Date(), ...row };
    (this.tables[table] ??= []).push(stored);
    return stored;
  }

  private async query(raw: string, values: unknown[] = []): Promise<{ rows: Row[]; rowCount: number }> {
    const sql = raw.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
    this.statements.push(sql);
    const result = (rows: Row[]) => ({
      rows: structuredClone(sql.includes('AS locked_at_token')
        ? rows.map(row => ({ ...row, locked_at_token: row.locked_at ? (row.locked_at.getTime() / 1000).toFixed(6) : null }))
        : rows),
      rowCount: rows.length,
    });
    if (sql === 'BEGIN') { this.snapshot = structuredClone(this.tables); return result([]); }
    if (sql === 'COMMIT') { this.snapshot = null; return result([]); }
    if (sql === 'ROLLBACK') { this.tables = this.snapshot!; this.snapshot = null; return result([]); }
    const savepoint = sql.match(/^SAVEPOINT (\w+)$/);
    if (savepoint) { this.savepoints.set(savepoint[1]!, structuredClone(this.tables)); return result([]); }
    const rollback = sql.match(/^ROLLBACK TO SAVEPOINT (\w+)$/);
    if (rollback) { this.tables = structuredClone(this.savepoints.get(rollback[1]!)!); return result([]); }
    const release = sql.match(/^RELEASE SAVEPOINT (\w+)$/);
    if (release) { this.savepoints.delete(release[1]!); return result([]); }

    const insert = sql.match(/^INSERT INTO (\w+) \(([^)]+)\)/);
    if (insert) {
      const table = insert[1]!;
      if (this.failInsert === table) throw new Error(`injected ${table} insert failure`);
      let args = values;
      if (table === 'observation_generation_job_events') {
        args = [values[0], values[1], values[3], values[4], values[5], values[6]];
      }
      const columns = insert[2]!.split(',').map(c => c.trim());
      const row: Row = {};
      columns.forEach((column, i) => {
        const value = args[i];
        row[column] = ['payload', 'metadata', 'details', 'embedding'].includes(column) && typeof value === 'string'
          ? JSON.parse(value) : value;
      });
      if (table === 'observation_generation_jobs') {
        Object.assign(row, {
          attempts: 0, locked_at: null, locked_by: null, next_attempt_at: null,
          completed_at: null, failed_at: null, cancelled_at: null, last_error: null,
        });
      }
      const conflictKeys: Record<string, string[]> = {
        agent_events: ['idempotency_key'], observation_generation_jobs: ['idempotency_key'],
        observations: ['team_id', 'project_id', 'generation_key'],
        observation_sources: ['observation_id', 'source_type', 'source_id'],
      };
      const keys = conflictKeys[table];
      const existing = keys && this.rows(table).find(old => keys.every(k => old[k] === row[k]));
      if (existing) {
        if (table === 'observation_generation_jobs') {
          existing.payload = { ...existing.payload, ...row.payload, generation_job_id: existing.id };
        }
        return result([existing]);
      }
      if (table === 'agent_events') Object.assign(row, { received_at: new Date() });
      return result([this.seed(table, row)]);
    }

    if (sql.startsWith('UPDATE observation_generation_jobs')) {
      const row = this.rows('observation_generation_jobs').find(r =>
        r.id === values[0] && r.project_id === values[5] && r.team_id === values[6]);
      if (!row) return result([]);
      const transitions: Record<string, unknown[]> = {
        queued: ['processing', 'failed', 'cancelled'], processing: ['queued', 'completed', 'failed', 'cancelled'],
      };
      if (!transitions[row.status]?.includes(values[1])) return result([]);
      row.status = values[1];
      row.last_error = values[4] ? JSON.parse(String(values[4])) : null;
      row.next_attempt_at = values[3];
      row.locked_by = values[2];
      if (values[1] === 'processing') { row.attempts++; row.locked_at = new Date(); }
      return result([row]);
    }
    if (sql.startsWith('UPDATE server_sessions')) {
      const row = this.scoped('server_sessions', values)[0];
      if (row) row.ended_at ??= new Date();
      return result(row ? [row] : []);
    }
    if (sql.startsWith('UPDATE observations SET content = content')) {
      if (this.failReindex) throw new Error('injected reindex failure');
      return result(this.scoped('observations', values));
    }
    const select = sql.match(/^SELECT .*? FROM (\w+)/);
    if (select && !sql.includes(' JOIN ')) {
      const table = select[1]!;
      const predicates = [...sql.matchAll(/(?:\b\w+\.)?(\w+) = \$(\d+)/g)];
      const rows = this.rows(table).filter(row => predicates.every(([, col, n]) => row[col!] === values[Number(n) - 1]));
      return result(sql.includes("metadata->>'project'") ? rows.map(row => ({ project: row.metadata.project })) : rows);
    }
    throw new Error(`Unsupported fixture SQL: ${sql}`);
  }

  private scoped(table: string, values: unknown[]): Row[] {
    return this.rows(table).filter(row => row.id === values[0] && row.project_id === values[1] && row.team_id === values[2]);
  }
}
