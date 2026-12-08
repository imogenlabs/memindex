import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const SKILL_PATH = resolve(import.meta.dir, '../../plugin/skills/weekly-digests/SKILL.md');

function extractStep2Bash(): string {
  const markdown = readFileSync(SKILL_PATH, 'utf-8');
  const step2Index = markdown.indexOf('### Step 2:');
  expect(step2Index).toBeGreaterThan(-1);
  const afterStep2 = markdown.slice(step2Index);
  const match = afterStep2.match(/```bash\n([\s\S]*?)```/);
  expect(match).not.toBeNull();
  return match![1];
}

describe('weekly-digests skill Step 2 timeline fetch', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'weekly-digests-skill-'));
  });

  afterEach(() => {
    removeTree(root, tmpdir());
  });

  it('preserves an existing saved timeline when memcurl fails', () => {
    mkdirSync(join(root, '.scratch'), { recursive: true });
    const timelinePath = join(root, '.scratch', 'memindex-timeline.md');
    writeFileSync(timelinePath, 'existing saved timeline\n');

    const snippet = extractStep2Bash();
    const scriptPath = join(root, 'run.sh');
    writeFileSync(scriptPath, `memcurl() { echo "error body" >&2; return 1; }\nWORKER_PORT=38700\n${snippet}`);
    const result = spawnSync('bash', [scriptPath], { cwd: root, encoding: 'utf-8' });

    expect(result.status).not.toBe(0);
    expect(readFileSync(timelinePath, 'utf-8')).toBe('existing saved timeline\n');
  });

  it('preserves an existing saved timeline when memcurl returns an empty body', () => {
    mkdirSync(join(root, '.scratch'), { recursive: true });
    const timelinePath = join(root, '.scratch', 'memindex-timeline.md');
    writeFileSync(timelinePath, 'existing saved timeline\n');

    const snippet = extractStep2Bash();
    const scriptPath = join(root, 'run.sh');
    writeFileSync(scriptPath, `memcurl() { return 0; }\nWORKER_PORT=38700\n${snippet}`);
    const result = spawnSync('bash', [scriptPath], { cwd: root, encoding: 'utf-8' });

    expect(result.status).not.toBe(0);
    expect(readFileSync(timelinePath, 'utf-8')).toBe('existing saved timeline\n');
  });

  it('replaces the saved timeline when memcurl succeeds with a non-empty body', () => {
    mkdirSync(join(root, '.scratch'), { recursive: true });
    const timelinePath = join(root, '.scratch', 'memindex-timeline.md');
    writeFileSync(timelinePath, 'old timeline\n');

    const snippet = extractStep2Bash();
    const scriptPath = join(root, 'run.sh');
    writeFileSync(scriptPath, `memcurl() { printf '### Dec 7, 2026\\n1 10:00a ● Test\\n'; }\nWORKER_PORT=38700\n${snippet}`);
    const result = spawnSync('bash', [scriptPath], { cwd: root, encoding: 'utf-8' });

    expect(result.status).toBe(0);
    expect(readFileSync(timelinePath, 'utf-8')).toContain('### Dec 7, 2026');
  });
});
