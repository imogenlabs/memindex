import { test, expect } from 'bun:test';
import { PostgresProjectsRepository } from '../../../src/storage/postgres/projects.ts';

test('project discovery orders duplicate names by the same age and ID as session routing (4867594302)', async () => {
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      queries.push(sql);
      return { rows: [{ id: 'older', team_id: 'team', name: 'agent', metadata: {}, created_at: new Date(0), updated_at: new Date(0) }] };
    },
  };
  const projects = new PostgresProjectsRepository(client as never);
  await projects.listForScope('team');
  expect(queries[0]).toMatch(/ORDER BY p\.name, p\.created_at, p\.id/);
  queries.length = 0;
  await projects.findOrCreateByName({ teamId: 'team', name: 'agent' });
  expect(queries[1]).toMatch(/ORDER BY created_at, id LIMIT 1/);
});
