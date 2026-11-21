import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

// Keep provider settings and module loading in an isolated process, as in the
// existing knowledge-provider tests. The real agent selects and renders evidence.
const fixture = String.raw`
  import { mkdirSync, writeFileSync } from 'node:fs';
  import { dirname } from 'node:path';
  const { KnowledgeAgent } = await import('./src/services/worker/knowledge/KnowledgeAgent.ts');
  const { paths } = await import('./src/shared/paths.ts');
  mkdirSync(dirname(paths.settings()), { recursive: true });
  writeFileSync(paths.settings(), JSON.stringify({ MEMINDEX_PROVIDER: 'openrouter' }));
  const cases = JSON.parse(process.env.CORPUS_CASES);
  const observation = (id, title, extra = {}) => ({
    id, type: 'discovery', title, subtitle: null, narrative: null, facts: [],
    concepts: [], files_read: [], files_modified: [], project: 'fixture',
    created_at: '', created_at_epoch: id * 1000, ...extra,
  });
  const outcomes = [];
  for (const testCase of cases) {
    const observations = testCase.observations
      ? testCase.observations.map(o => observation(o.id, o.title, o.extra))
      : [observation(41, testCase.title, testCase.extra),
          observation(42, 'Unrelated recent note', { narrative: 'padding '.repeat(20) })];
    const corpus = { version: 1, name: 'unicode-evidence', description: 'Evidence selection',
      created_at: '', updated_at: '', filter: {},
      stats: { observation_count: observations.length, token_estimate: 1,
        date_range: { earliest: '', latest: '' }, type_breakdown: {} },
      system_prompt: 'Use only the supplied notes.', session_id: 'api:openrouter:fixture', observations };
    const original = JSON.stringify(observations);
    let history;
    const agent = new KnowledgeAgent({ write() {} }, { openrouter: { queryText: async messages => {
      history = messages; return { content: 'Answer from the selected evidence.' };
    } } });
    await agent.query(corpus, testCase.question);
    outcomes.push({ prompt: history.map(m => m.content).join('\n'),
      observationsUnchanged: JSON.stringify(observations) === original });
  }
  console.log(JSON.stringify(outcomes));
`;

export type SelectionOutcome = { prompt: string; observationsUnchanged: boolean };

export function runCases(inputs: object[]): SelectionOutcome[] {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-unicode-'));
  try {
    const run = Bun.spawnSync([process.execPath, '-e', fixture], {
      cwd: join(import.meta.dir, '../../..'), stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, HOME: join(dir, 'home'), MEMINDEX_DATA_DIR: join(dir, 'data'),
        CLAUDE_CONFIG_DIR: join(dir, 'config'), MEMINDEX_PROVIDER: 'openrouter', CORPUS_CASES: JSON.stringify(inputs) },
    });
    if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
    return JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
  } finally { removeTree(dir, tmpdir()); }
}
