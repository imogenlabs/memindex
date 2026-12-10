import { afterEach, beforeEach, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const markdown = readFileSync(resolve(import.meta.dir, '../../plugin/skills/weekly-digests/SKILL.md'), 'utf8');
const step2 = markdown.slice(markdown.indexOf('### Step 2:')).match(/```bash\n([\s\S]*?)```/)![1];
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'weekly-initializing-')); });
afterEach(() => { removeTree(root, tmpdir()); });

function fetchTimeline(body: string, existing = true) {
  mkdirSync(join(root, '.scratch'));
  const saved = join(root, '.scratch/memindex-timeline.md');
  if (existing) writeFileSync(saved, 'previous timeline\n');
  writeFileSync(join(root, 'response'), body);
  const script = join(root, 'fetch.sh');
  writeFileSync(script, `memcurl() { cat response; }\nWORKER_PORT=38700\n${step2}`);
  return { saved, result: spawnSync('bash', [script], { cwd: root, encoding: 'utf8' }) };
}

it('preserves the saved timeline when an HTTP-success body is the initialization envelope', () => {
  const { saved, result } = fetchTimeline('{"content":[{"type":"text","text":""}]}');
  expect(result.status).toBe(1);
  expect(readFileSync(saved, 'utf8')).toBe('previous timeline\n');
  expect(readdirSync(join(root, '.scratch'))).toEqual(['memindex-timeline.md']);
});

it('does not create a saved timeline from a formatted initialization envelope', () => {
  const { saved, result } = fetchTimeline(JSON.stringify({ content: [{ type: 'text', text: '' }] }, null, 2), false);
  expect(result.status).toBe(1);
  expect(existsSync(saved)).toBe(false);
  expect(readdirSync(join(root, '.scratch'))).toEqual([]);
});

it('still saves a Markdown timeline containing a quoted JSON example', () => {
  const body = '### Dec 7, 2026\n1 10:00a ● Explained {"content":[{"type":"text","text":""}]}\n';
  const { saved, result } = fetchTimeline(body);
  expect(result.status).toBe(0);
  expect(readFileSync(saved, 'utf8')).toBe(body);
});
