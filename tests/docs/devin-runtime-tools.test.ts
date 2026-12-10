import { expect, test } from 'bun:test';
import { readFileSync } from 'fs';

test('Devin session verification selects search tools for the configured runtime', () => {
  const guide = readFileSync('docs/public/devin-integration.mdx', 'utf8').split('## Check a session')[1].split('## What gets captured')[0];
  const rows = guide.split('\n').filter(line => line.startsWith('|'));
  const worker = rows.find(row => /worker/i.test(row));
  const server = rows.find(row => /server/i.test(row));
  expect(worker).toContain('`mem_search`');
  expect(worker).toContain('`timeline`');
  expect(worker).toContain('`get_observations`');
  expect(server).toContain('`observation_search`');
  expect(server).toContain('`observation_context`');
  expect(server).not.toContain('`mem_search`');
});
