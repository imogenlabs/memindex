import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { removeTree } from '../../src/shared/safe-remove.js';

const script = join(import.meta.dir, '../../scripts/upstream-watch.cjs');
const roots: string[] = [];
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function repo(root: string) {
  mkdirSync(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
}
function commit(root: string, file: string, text: string | Uint8Array, title: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
  git(root, 'add', file);
  git(root, 'commit', '-qm', title);
  return git(root, 'rev-parse', 'HEAD');
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memindex-upstream-watch-'));
  roots.push(root);
  const upstream = join(root, 'upstream');
  const target = join(root, 'target');
  repo(upstream); repo(target);
  const from = commit(upstream, 'src/server/auth.ts', 'const safe = false;\n', 'Initial');
  commit(target, 'src/server/auth.ts', 'const safe = false;\n', 'Initial');
  commit(target, 'src/storage/postgres/pool.ts', 'const retry = true;\n', 'Existing fix');
  git(target, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const handled = join(root, 'handled.txt');
  writeFileSync(handled, `handled through ${from} fixture baseline\n`);
  return { root, upstream, target, from, handled, out: join(root, 'out') };
}
function run(f: ReturnType<typeof fixture>, extra: string[] = []) {
  return spawnSync('node', [script, 'scan', '--upstream', f.upstream, '--target', f.target,
    '--from', f.from, '--handled', f.handled, '--out', f.out, ...extra], { encoding: 'utf8' });
}
function report(f: ReturnType<typeof fixture>) {
  return JSON.parse(readFileSync(join(f.out, 'report.json'), 'utf8'));
}
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });

describe('upstream watch scan', () => {
  it('plans one shared issue when a window holds more security fixes than the issue limit', () => {
    const f = fixture();
    for (let i = 0; i < 16; i++) commit(f.upstream, 'src/server/auth.ts', `guard ${i}\n`, 'fix(auth): reject invalid credentials');
    const result = run(f);
    expect(result.status).toBe(0);
    expect(report(f).rows).toHaveLength(16);
    expect(report(f).delivery).toEqual({ highSecurity: 16, digestChanges: 0, issues: 1 });
    expect(readFileSync(join(f.out, 'report.md'), 'utf8')).toContain('16 changes');
    expect(existsSync(join(f.out, 'next-state.json'))).toBe(true);
  });

  it('treats the baseline ancestry and individual dispositions as handled despite different source', () => {
    const f = fixture();
    const baseline = commit(f.upstream, 'src/server/auth.ts', 'baseline\n', 'fix: earlier input guard');
    const ported = commit(f.upstream, 'src/server/auth.ts', 'ported\n', 'fix(auth): reject bad credentials');
    const fresh = commit(f.upstream, 'src/server/auth.ts', 'fresh\n', 'fix: retain new input');
    writeFileSync(f.handled, `# Hand-reviewed history\nhandled through ${baseline} reviewed history\n${ported.slice(0, 9)} ported by hand in another commit\n`);
    expect(run(f).status).toBe(0);
    expect(report(f).rows.map((row: any) => [row.commit, row.status])).toEqual([
      [baseline, 'handled'], [ported, 'handled'], [fresh, 'applies'],
    ]);
    expect(report(f).rows[1].reason).toContain('ported by hand');
    const result = spawnSync('node', [script, 'scan', '--upstream', f.upstream, '--target', f.target,
      '--handled', f.handled, '--out', f.out], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(report(f).from).toBe(baseline);
    expect(report(f).rows.map((row: any) => row.commit)).toEqual([ported, fresh]);
  });

  it('fails closed for malformed or unresolvable ledger entries', () => {
    const f = fixture();
    for (const text of ['not a ledger entry\n', `handled through ${f.from} baseline\n${'f'.repeat(40)} handled elsewhere\n`]) {
      writeFileSync(f.handled, text);
      expect(run(f).status).toBe(1);
      expect(existsSync(join(f.out, 'next-state.json'))).toBe(false);
    }
  });

  it('seeds only one reviewed-history baseline in the checked-in ledger', () => {
    const lines = readFileSync(join(import.meta.dir, '../../scripts/upstream-watch-handled.txt'), 'utf8')
      .split('\n').filter(line => line.trim() && !line.startsWith('#'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^handled through 99f8bed8256050b79933abf7a5e64590bb3cce2f\s+\S/);
  });

  it('uses word-level title evidence or a new security changelog entry, never arbitrary diff text', () => {
    const { kindOf } = require('../../scripts/upstream-watch.cjs');
    const code = 'diff --git a/src/card.ts b/src/card.ts\n+++ b/src/card.ts\n@@ -1 +1 @@\n const security = true;\n+const symlink = true;';
    for (const title of [
      'chore: bump version to 16.0.2', 'docs: update CHANGELOG for v16.0.1',
      'chore: bump version to 16.0.1', 'docs(community-sweep): install each worktree with bun install',
      'fix(session-start-card): draw the card on Team and Enterprise accounts',
      'fix: tolerate tokenization and secretions', 'fix: preserve preauthorization and injections',
      'fix: handle ordinary input\n\nThis module also uses security helpers.',
    ]) expect(kindOf(title, code)).not.toBe('security');
    for (const title of [
      "fix(codex): never hard-link the user's auth.json into the private Codex home",
      'fix(auth): handle refresh', 'security: close CVE-2026-1234', 'fix: prevent sandbox escape',
      'fix: redact credentials', 'Prevent API key leakage through request URLs',
    ]) expect(kindOf(title, '')).toBe('security');
    expect(kindOf('fix: guard input', 'diff --git a/changes/guard.security.md b/changes/guard.security.md\n+++ b/changes/guard.security.md\n@@ -0,0 +1 @@\n+Reject escaped input.')).toBe('security');
    expect(kindOf('fix: guard input', 'diff --git a/CHANGELOG.md b/CHANGELOG.md\n+++ b/CHANGELOG.md\n@@ -1,2 +1,3 @@\n ### Security\n+- Reject escaped input.\n ### Fixed')).toBe('security');
    expect(kindOf('fix: guard input', 'diff --git a/CHANGELOG.md b/CHANGELOG.md\n+++ b/CHANGELOG.md\n@@ -1,2 +1,3 @@\n ### Security\n - Old security fix\n+### Fixed\n+- Repair input.')).toBe('fix');
  });

  it('never marks maintenance commits applicable even when runtime paths or security entries change', () => {
    const f = fixture();
    for (const title of ['chore: rotate token', 'docs: security notes', 'ci: security check', 'test: security fixture',
      'promote: 16.0.2', 'Bump version to 16.0.2', 'Update CHANGELOG for v16.0.2']) {
      commit(f.upstream, 'src/server/auth.ts', `${title}\n`, title);
    }
    expect(run(f).status).toBe(0);
    expect(report(f).rows.every((row: any) => row.kind === 'other' && row.status === 'does not apply')).toBe(true);
  });

  it('reports fixes and already-present server changes while keeping features out of fix rows', () => {
    const f = fixture();
    const fix = commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix(server): handle invalid input');
    const present = commit(f.upstream, 'src/storage/postgres/pool.ts', 'const retry = true;\n', 'perf(postgres): retry connections');
    const feature = commit(f.upstream, 'src/server/new.ts', 'export const feature = true;\n', 'feat(server): add example');
    expect(run(f).status).toBe(0);
    const r = report(f);
    expect(r.rows.map((row: any) => [row.commit, row.status])).toEqual([[fix, 'applies'], [present, 'already present'], [feature, 'applies']]);
    expect(r.rows[2].kind).toBe('feature');
    expect(r.target).toBe(git(f.target, 'rev-parse', 'origin/main'));
    expect(readFileSync(join(f.out, 'report.md'), 'utf8')).toContain('| Commit | Title | Kind | Assessment | Paths |');
    expect(existsSync(join(f.out, 'next-state.json'))).toBe(true);
  });

  it('checks the committed target ref rather than dirty checkout files', () => {
    const f = fixture();
    commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix: guard inputs');
    writeFileSync(join(f.target, 'src/server/auth.ts'), 'const safe = true;\n');
    expect(run(f).status).toBe(0);
    expect(report(f).rows[0].status).toBe('applies');
  });

  it('flags security even without a conventional prefix and exits with a retained report', () => {
    const f = fixture();
    commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'Prevent API key leakage through request URLs');
    const result = run(f);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('security');
    expect(report(f).rows[0].kind).toBe('security');
  });

  it('keeps explicitly marked security-related features report-only', () => {
    const f = fixture();
    commit(f.upstream, 'src/server/new.ts', 'const authorization = true;\n', 'feat(server): add authorization controls');
    expect(run(f).status).toBe(0);
    expect(report(f).rows[0].kind).toBe('feature');
  });

  it('includes nonconventional changes and scopes server replay', () => {
    const f = fixture();
    commit(f.upstream, 'docs/example.md', 'Example\n', 'fix: documentation');
    const untyped = commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'Preserve request ownership');
    expect(run(f, ['--paths', 'src/server,src/storage/postgres']).status).toBe(0);
    expect(report(f).rows.map((row: any) => row.commit)).toEqual([untyped]);
    expect(report(f).rows[0].kind).toBe('fix');
  });

  it('keeps scoped branch commits when a merge restores the first-parent path', () => {
    const f = fixture();
    const branch = git(f.upstream, 'branch', '--show-current');
    git(f.upstream, 'checkout', '-qb', 'discarded-fix');
    const fix = commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix: guard input');
    git(f.upstream, 'checkout', '-q', branch);
    commit(f.upstream, 'src/server-extra/example.ts', 'example\n', 'fix: unrelated sibling');
    git(f.upstream, 'merge', '-q', '--no-ff', '--no-commit', 'discarded-fix');
    git(f.upstream, 'restore', '--source=HEAD', '--staged', '--worktree', 'src/server/auth.ts');
    git(f.upstream, 'commit', '-qm', 'Merge without the server change');
    const resolution = commit(f.upstream, 'src/storage/postgres/pool.ts', 'retry\n', 'fix: retry connections');
    expect(run(f, ['--paths', 'src/server,src/storage/postgres']).status).toBe(0);
    expect(report(f).rows.map((row: any) => row.commit)).toEqual([fix, resolution]);
  });

  it('keeps mode changes and absent runtime deletions open for review', () => {
    const f = fixture();
    git(f.upstream, 'update-index', '--chmod=+x', 'src/server/auth.ts');
    git(f.upstream, 'commit', '-qm', 'fix: make launcher executable');
    expect(run(f).status).toBe(0);
    expect(report(f).rows[0].status).toBe('applies');
    const added = commit(f.upstream, 'src/server/old.ts', 'const unsafe = true;\n', 'Initial legacy module');
    git(f.upstream, 'rm', 'src/server/old.ts');
    git(f.upstream, 'commit', '-qm', 'fix: remove unsafe legacy module');
    expect(run(f, ['--from', added]).status).toBe(0);
    expect(report(f).rows[0].status).toBe('applies');
  });

  it('includes merged independent roots and merge resolutions without losing the window', () => {
    const f = fixture();
    const branch = git(f.upstream, 'branch', '--show-current');
    git(f.upstream, 'checkout', '-q', '--orphan', 'independent');
    const independent = commit(f.upstream, 'src/server/independent.ts', 'independent\n', 'fix: preserve imported server state');
    git(f.upstream, 'checkout', '-q', branch);
    git(f.upstream, 'merge', '-q', '--no-ff', '--allow-unrelated-histories', '-m', 'Merge imported fixes', 'independent');
    const merged = git(f.upstream, 'rev-parse', 'HEAD');
    expect(run(f).status).toBe(0);
    expect(report(f).rows.map((row: any) => row.commit)).toEqual([independent, merged]);
  });

  it('keeps a renamed legacy entrypoint open when main still retains the old path', () => {
    const f = fixture();
    commit(f.target, 'src/server/safe.ts', 'const safe = false;\n', 'New entrypoint');
    git(f.target, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(f.upstream, 'mv', 'src/server/auth.ts', 'src/server/safe.ts');
    git(f.upstream, 'commit', '-qm', 'fix: retire legacy entrypoint');
    expect(run(f).status).toBe(0);
    expect(report(f).rows[0].status).toBe('applies');
    expect(report(f).rows[0].paths).toContain('src/server/auth.ts');
  });

  it('keeps new runtime locations open instead of assuming unknown directories are irrelevant', () => {
    const f = fixture();
    commit(f.upstream, 'config/guard.cjs', 'const safe = true;\n', 'fix: guard startup configuration');
    expect(run(f).status).toBe(0);
    expect(report(f).rows[0].status).toBe('applies');
  });

  it('does not mistake different binary bytes for identical decoded text', () => {
    const f = fixture();
    commit(f.target, 'src/server/encoded.bin', new Uint8Array([254]), 'Encoded fixture');
    git(f.target, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    commit(f.upstream, 'src/server/encoded.bin', new Uint8Array([255]), 'fix: preserve encoded bytes');
    expect(run(f).status).toBe(0);
    expect(report(f).rows[0].status).toBe('applies');
  });

  it('fails visibly for broken repositories, missing baselines, and reversed windows', () => {
    const f = fixture();
    const to = commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix: inputs');
    for (const extra of [['--upstream', join(f.root, 'missing')], ['--from', 'missing'], ['--from', to, '--to', f.from]]) {
      const result = run(f, extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Upstream watch failed');
      expect(readFileSync(join(f.out, 'failure.md'), 'utf8')).toContain('failed');
      expect(existsSync(join(f.out, 'next-state.json'))).toBe(false);
    }
  });
});

describe('upstream watch delivery', () => {
  it('reads the first-run ledger baseline without creating an issue before preflight', async () => {
    const f = fixture();
    const issues: any[] = [];
    const request = async (method: string, route: string, body?: any) => {
      if (route === '/labels') return {};
      if (method === 'GET') return issues;
      const issue = { ...body, number: issues.length + 1 }; issues.push(issue); return issue;
    };
    const { loadState } = require('../../scripts/upstream-watch.cjs');
    expect((await loadState({ out: f.out, request, handled: f.handled })).lastChecked).toBe(f.from);
    expect(issues).toHaveLength(0);
    commit(f.upstream, 'src/server/auth.ts', 'guard\n', 'fix: validate input');
    expect(run(f).status).toBe(0);
    const { publish } = require('../../scripts/upstream-watch.cjs');
    await publish({ out: f.out, request });
    expect(issues.map(issue => issue.title)).toEqual([expect.stringContaining('Upstream digest:'), 'Upstream watch checkpoint']);
    expect(issues[1].body).toContain(report(f).to);
  });

  it('delivers High security separately and every remaining row in one digest before checkpointing', async () => {
    const f = fixture();
    commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix(security): prevent key leakage');
    commit(f.upstream, 'src/server/new.ts', 'feature\n', 'feat(server): add example');
    commit(f.upstream, 'src/worker/fix.ts', 'worker\n', 'fix: retain worker inputs');
    commit(f.upstream, 'docs/example.md', 'notes\n', 'docs: maintain examples');
    expect(run(f).status).toBe(0);
    const { publish } = require('../../scripts/upstream-watch.cjs');
    const issues: any[] = [{ number: 1, body: `<!-- upstream-watch-state -->\n\n\`\`\`json\n${JSON.stringify({ lastChecked: f.from })}\n\`\`\``, labels: [] }];
    const request = async (method: string, route: string, body?: any) => {
      if (route.startsWith('/labels')) return {};
      if (method === 'GET' && route.startsWith('/issues?')) return issues;
      if (method === 'POST' && route === '/issues') {
        const issue = { ...body, number: issues.length + 1 }; issues.push(issue); return issue;
      }
      if (method === 'PATCH' && route === '/issues/1') { Object.assign(issues[0], body); return issues[0]; }
      throw new Error(`Unexpected request ${method} ${route}`);
    };
    await publish({ out: f.out, request, notify: 'owner' });
    expect(issues.filter(issue => issue.title?.startsWith('High:'))).toHaveLength(1);
    expect(issues.find(issue => issue.title?.startsWith('High:')).body).toContain('@owner');
    const digests = issues.filter(issue => issue.title?.startsWith('Upstream digest:'));
    expect(digests).toHaveLength(1);
    expect(digests[0].body).toContain('add example');
    expect(digests[0].body).toContain('retain worker inputs');
    expect(digests[0].body).toContain('maintain examples');
    expect(digests[0].body).not.toContain('prevent key leakage');
    expect(issues[0].body).toContain(report(f).to);
    const count = issues.length;
    await publish({ out: f.out, request, notify: 'owner' });
    expect(issues).toHaveLength(count);
  });

  it('leaves the checkpoint unchanged when delivery fails and deduplicates a partial retry', async () => {
    const f = fixture();
    commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix: handle input');
    expect(run(f).status).toBe(0);
    const { publish } = require('../../scripts/upstream-watch.cjs');
    const initial = `<!-- upstream-watch-state -->\n\n\`\`\`json\n${JSON.stringify({ lastChecked: f.from })}\n\`\`\``;
    const issues: any[] = [{ number: 1, body: initial }];
    let broken = true;
    const request = async (method: string, route: string, body?: any) => {
      if (route.startsWith('/labels')) return {};
      if (method === 'GET') return issues;
      if (method === 'POST') { const issue = { ...body, number: issues.length + 1 }; issues.push(issue); return issue; }
      if (broken) throw new Error('Authentication failed');
      Object.assign(issues[0], body); return issues[0];
    };
    await expect(publish({ out: f.out, request })).rejects.toThrow('Authentication failed');
    expect(issues[0].body).toBe(initial);
    const firstCommit = report(f).rows[0].commit;
    commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\nconst bounded = true;\n', 'fix: bound input');
    expect(run(f).status).toBe(0);
    broken = false;
    await publish({ out: f.out, request });
    expect(issues).toHaveLength(3);
    expect(issues.slice(1).filter(issue => issue.body.includes(firstCommit))).toHaveLength(1);
    expect(issues[0].body).toContain(report(f).to);
  });

  it('scans only undelivered findings against the limit after a partial delivery and new commits', async () => {
    const f = fixture();
    for (let i = 0; i < 14; i++) {
      commit(f.upstream, 'src/server/auth.ts', `guard ${i}\n`, 'fix(auth): reject invalid credentials');
    }
    expect(run(f).status).toBe(0);
    const { loadState, publish } = require('../../scripts/upstream-watch.cjs');
    const initial = `<!-- upstream-watch-state -->\n\n\`\`\`json\n${JSON.stringify({ lastChecked: f.from })}\n\`\`\``;
    const issues: any[] = [{ number: 1, body: initial }];
    let broken = true;
    const request = async (method: string, route: string, body?: any) => {
      if (route === '/labels') return {};
      if (method === 'GET' && route.startsWith('/issues?')) return issues;
      if (method === 'POST' && route === '/issues') {
        if (broken && issues.length === 11) throw new Error('Delivery interrupted');
        const issue = { ...body, number: issues.length + 1 }; issues.push(issue); return issue;
      }
      if (method === 'PATCH' && route === '/issues/1') { Object.assign(issues[0], body); return issues[0]; }
      throw new Error(`Unexpected request ${method} ${route}`);
    };
    await expect(publish({ out: f.out, request })).rejects.toThrow('Delivery interrupted');
    expect(issues).toHaveLength(11);
    expect(issues[0].body).toBe(initial);
    for (let i = 14; i < 16; i++) {
      commit(f.upstream, 'src/server/auth.ts', `guard ${i}\n`, 'fix(auth): reject invalid credentials');
    }
    await loadState({ out: f.out, request, handled: f.handled });
    const retry = run(f, ['--state', join(f.out, 'state.json')]);
    expect(retry.status).toBe(0);
    expect(report(f).rows).toHaveLength(16);
    expect(report(f).delivery).toEqual({ highSecurity: 6, digestChanges: 0, issues: 6 });
    expect(existsSync(join(f.out, 'next-state.json'))).toBe(true);
    broken = false;
    await publish({ out: f.out, request });
    expect(issues).toHaveLength(17);
    for (const row of report(f).rows) {
      expect(issues.slice(1).filter(issue => issue.body.includes(`<!-- upstream-fix:${row.commit} -->`))).toHaveLength(1);
    }
    expect(issues[0].body).toContain(report(f).to);
  });

  it('rejects a stale baseline and scoped replay without advancing the checkpoint', async () => {
    const f = fixture();
    commit(f.upstream, 'src/server/auth.ts', 'const safe = true;\n', 'fix: handle input');
    expect(run(f).status).toBe(0);
    const { publish } = require('../../scripts/upstream-watch.cjs');
    const request = async (method: string) => {
      if (method === 'GET') return [{ number: 1, body: '<!-- upstream-watch-state -->\n```json\n{"lastChecked":"different"}\n```' }];
      if (method === 'PATCH') throw new Error('Must not advance');
      return {};
    };
    await expect(publish({ out: f.out, request })).rejects.toThrow('Checkpoint changed');
    expect(run(f, ['--paths', 'src/server']).status).toBe(0);
    await expect(publish({ out: f.out, request })).rejects.toThrow('Scoped replays');
  });

  it('reports rejected credentials without echoing the token or response body', async () => {
    const { apiRequest } = require('../../scripts/upstream-watch.cjs');
    const server = Bun.serve({ port: 0, fetch: () => new Response('sensitive response', { status: 401 }) });
    try {
      const request = apiRequest('owner/repo', 'broken-token', `http://127.0.0.1:${server.port}`);
      await expect(request('GET', '/issues')).rejects.toThrow('HTTP 401');
      try { await request('GET', '/issues'); } catch (error) {
        expect(String(error)).not.toContain('broken-token');
        expect(String(error)).not.toContain('sensitive response');
      }
    } finally { server.stop(true); }
  });

  it('paces issue writes and sends JSON requests to the API', async () => {
    const { apiRequest } = require('../../scripts/upstream-watch.cjs');
    const received: { time: number; type: string | null; title: string }[] = [];
    const server = Bun.serve({ port: 0, async fetch(request) {
      const body = await request.json() as { title: string };
      received.push({ time: Date.now(), type: request.headers.get('content-type'), title: body.title });
      return Response.json({ number: received.length });
    } });
    try {
      const request = apiRequest('owner/repo', 'fixture-token', `http://127.0.0.1:${server.port}`);
      await request('POST', '/issues', { title: 'First finding' });
      await request('POST', '/issues', { title: 'Second finding' });
      expect(received[1].time - received[0].time).toBeGreaterThanOrEqual(1000);
      expect(received.map(item => item.type)).toEqual(['application/json', 'application/json']);
      expect(received.map(item => item.title)).toEqual(['First finding', 'Second finding']);
    } finally { server.stop(true); }
  });

  it('delivers oversized security and digest rows with complete-report references before checkpointing', async () => {
    const f = fixture();
    const rows = ['security', 'fix'].map((kind, index) => ({
      commit: String(index + 1).repeat(40), title: 'fix: bound input', kind, status: 'applies', reason: 'review required',
      paths: Array.from({ length: 4000 }, (_, i) => `src/server/long-changed-path-${i}.ts`), area: 'server',
    }));
    mkdirSync(f.out);
    const complete = JSON.stringify({ from: f.from, to: 'a'.repeat(40), target: 'b'.repeat(40), paths: [], rows });
    writeFileSync(join(f.out, 'report.json'), complete);
    const issues: any[] = [{ number: 1, body: `<!-- upstream-watch-state -->\n\`\`\`json\n${JSON.stringify({ lastChecked: f.from })}\n\`\`\`` }];
    const request = async (method: string, route: string, body?: any) => {
      if (route === '/labels') return {};
      if (method === 'GET') return issues;
      if (method === 'POST' && route === '/issues') {
        if (body.body.length > 65536) throw new Error('Issue body exceeds service limit');
        const issue = { ...body, number: issues.length + 1 }; issues.push(issue); return issue;
      }
      if (method === 'PATCH' && route === '/issues/1') { Object.assign(issues[0], body); return issues[0]; }
      throw new Error(`Unexpected request ${method} ${route}`);
    };
    const { publish } = require('../../scripts/upstream-watch.cjs');
    await publish({ out: f.out, request, notify: 'owner', runUrl: 'https://github.com/owner/repo/actions/runs/123' });
    const security = issues.find(issue => issue.title?.startsWith('High:'));
    expect(security.body).toContain('@owner');
    expect(security.body).toContain(`<!-- upstream-security:${rows[0].commit} -->`);
    for (const issue of issues.slice(1)) {
      expect(issue.body.length).toBeLessThan(50000);
      expect(issue.body).toContain('https://github.com/owner/repo/actions/runs/123#artifacts');
      expect(issue.body).toContain('report.json');
    }
    const bodies = issues.slice(1).map(issue => issue.body).join('\n');
    for (const row of rows) expect(bodies).toContain(`<!-- upstream-fix:${row.commit} -->`);
    expect(issues[0].body).toContain('a'.repeat(40));
    expect(JSON.parse(readFileSync(join(f.out, 'delivered.json'), 'utf8')).fixes).toBe(2);
    expect(readFileSync(join(f.out, 'report.json'), 'utf8')).toBe(complete);
    const count = issues.length;
    await publish({ out: f.out, request });
    expect(issues).toHaveLength(count);
  });

  it('delivers an oversized digest as a count with the report link and advances the checkpoint', async () => {
    const f = fixture();
    const rows = Array.from({ length: 1200 }, (_, index) => ({
      commit: index.toString(16).padStart(40, '0'), title: 'x', kind: 'fix', status: 'applies', reason: 'x', paths: [], area: 'worker',
    }));
    mkdirSync(f.out);
    writeFileSync(join(f.out, 'report.json'), JSON.stringify({ from: f.from, to: 'a'.repeat(40), target: 'b'.repeat(40), paths: [], rows }));
    const issues: any[] = [{ number: 1, body: `<!-- upstream-watch-state -->\n\`\`\`json\n${JSON.stringify({ lastChecked: f.from })}\n\`\`\`` }];
    const request = async (method: string, route: string, body?: any) => {
      if (route === '/labels') return {};
      if (method === 'GET') return issues;
      if (method === 'POST') {
        if (body.body.length > 65536) throw new Error('Issue body exceeds service limit');
        const issue = { ...body, number: issues.length + 1 }; issues.push(issue); return issue;
      }
      Object.assign(issues[0], body); return issues[0];
    };
    const { publish } = require('../../scripts/upstream-watch.cjs');
    const initial = issues[0].body;
    await publish({ out: f.out, request, runUrl: 'https://github.com/owner/repo/actions/runs/123' });
    expect(issues).toHaveLength(2);
    expect(issues[1].body).toContain('1200 other upstream changes');
    expect(issues[1].body).toContain('https://github.com/owner/repo/actions/runs/123#artifacts');
    expect(issues[0].body).not.toBe(initial);
    expect(issues[0].body).toContain('a'.repeat(40));
    expect(report(f).rows).toHaveLength(1200);
  });

  it.each([[14, true, 15], [15, false, 15], [15, true, 2], [16, false, 1], [250, true, 4]])(
    'delivers every security fix within the 15-issue limit (%s security, digest %s)', async (high, digest, count) => {
      const f = fixture();
      const rows = Array.from({ length: high }, (_, index) => ({
        commit: index.toString(16).padStart(40, '0'), title: `fix(auth): guard input ${'x'.repeat(400)}`, kind: 'security',
        status: 'applies', reason: 'review required', paths: [], area: 'server',
      }));
      const fixes = rows.map(row => row.commit);
      if (digest) rows.push({ ...rows[0], commit: 'd'.repeat(40), title: 'docs: examples', kind: 'other', status: 'does not apply' });
      mkdirSync(f.out);
      writeFileSync(join(f.out, 'report.json'), JSON.stringify({ from: f.from, to: 'a'.repeat(40), target: 'b'.repeat(40), paths: [], rows }));
      const initial = `<!-- upstream-watch-state -->\n\`\`\`json\n${JSON.stringify({ lastChecked: f.from })}\n\`\`\``;
      const mutations: any[] = [];
      const request = async (method: string, route: string, body?: any) => {
        if (method === 'GET') return [{ number: 1, body: initial }];
        mutations.push({ method, route, body });
        return { number: mutations.length + 1, ...body };
      };
      const { publish } = require('../../scripts/upstream-watch.cjs');
      await publish({ out: f.out, request, notify: 'owner' });
      const opened = mutations.filter(item => item.route === '/issues').map(item => item.body);
      expect(opened).toHaveLength(count);
      for (const issue of opened) expect(Buffer.byteLength(issue.body)).toBeLessThanOrEqual(60000);
      const alerts = opened.filter(issue => issue.labels.includes('security'));
      for (const issue of alerts) expect(issue.body).toContain('@owner');
      const bodies = alerts.map(issue => issue.body).join('\n');
      for (const fix of fixes) expect(bodies.split(`<!-- upstream-security:${fix} -->`)).toHaveLength(2);
      expect(mutations.at(-1).method).toBe('PATCH');
      expect(mutations.at(-1).body.body).toContain('a'.repeat(40));
    });

  it('counts a missing checkpoint toward the issue limit', async () => {
    const f = fixture();
    const rows = Array.from({ length: 15 }, (_, index) => ({
      commit: index.toString(16).padStart(40, '0'), title: 'fix(auth): guard input', kind: 'security',
      status: 'applies', reason: 'review required', paths: [], area: 'server',
    }));
    mkdirSync(f.out);
    writeFileSync(join(f.out, 'report.json'), JSON.stringify({ from: f.from, to: 'a'.repeat(40), target: 'b'.repeat(40), paths: [], rows }));
    const opened: any[] = [];
    const request = async (method: string, route: string, body?: any) => {
      if (method === 'GET') return [];
      if (route === '/issues') opened.push(body);
      return { number: opened.length };
    };
    const { publish } = require('../../scripts/upstream-watch.cjs');
    await publish({ out: f.out, request });
    expect(opened.map(issue => issue.title)).toEqual([expect.stringContaining('15 upstream security fixes'), 'Upstream watch checkpoint']);
  });
});
