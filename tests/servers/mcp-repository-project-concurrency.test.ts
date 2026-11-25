// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const sourceRoot = join(import.meta.dir, '../..');
let root: string;
let worktree: string;
let realGit: string;

describe.skipIf(process.platform === 'win32')('MCP checkout scope during repository metadata lookup', () => {
  beforeAll(() => {
    const executable = Bun.which('git');
    if (!executable) throw new Error('Git is required for the MCP repository fixture');
    realGit = realpathSync(executable);
    root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-mcp-repository-')));
    const mainCheckout = join(root, 'catalog');
    const administrativeDirectory = join(root, 'metadata', 'catalog-admin');
    worktree = join(root, 'repair-catalog');
    for (const folder of [mainCheckout, join(root, 'metadata'), join(root, 'home'), join(root, 'data'), join(root, 'shim')]) {
      mkdirSync(folder, { recursive: true });
    }
    const git = (cwd: string, ...args: string[]) => execFileSync(realGit, [
      '-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', ...args,
    ], { stdio: 'pipe', timeout: 15000 });
    git(mainCheckout, 'init', '-q', '--separate-git-dir', administrativeDirectory);
    git(mainCheckout, 'config', 'core.worktree', mainCheckout);
    git(mainCheckout, 'commit', '--allow-empty', '-qm', 'fixture');
    git(mainCheckout, 'worktree', 'add', '-q', '-b', 'repair-catalog', worktree);

    const shim = join(root, 'shim', 'git');
    writeFileSync(shim, `#!/bin/sh
for argument in "$@"; do
  if [ "$argument" = config ]; then
    printf 'config reached\\n' >> "$MEMINDEX_GIT_CONFIG_HIT"
    attempt=0
    while [ ! -e "$MEMINDEX_GIT_CONFIG_GATE" ] && [ "$attempt" -lt 200 ]; do
      /bin/sleep 0.02
      attempt=$((attempt + 1))
    done
    if [ ! -e "$MEMINDEX_GIT_CONFIG_GATE" ]; then exit 75; fi
  fi
done
exec "$MEMINDEX_REAL_GIT" "$@"
`);
    chmodSync(shim, 0o755);
  });

  afterAll(() => {
    if (root) removeTree(root, tmpdir());
  });

  it('includes canonical and historical projects after the first search overlaps a cold async lookup', () => {
    const gate = join(root, 'config-release');
    const hit = join(root, 'config-hit');
    const dataDirectory = join(root, 'data');
    const script = `
      const { mock } = await import('bun:test');
      const { existsSync, writeFileSync } = await import('node:fs');
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
      const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
      const stdio = { ...await import('@modelcontextprotocol/sdk/server/stdio.js') };
      const { workerChallengeAnswer } = await import(${JSON.stringify(join(sourceRoot, 'tests/helpers/worker-identity.ts'))});
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      mock.module('@modelcontextprotocol/sdk/server/stdio.js', () => ({
        ...stdio, StdioServerTransport: class { constructor() { return serverSide; } },
      }));
      const queries = [];
      const worker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/api/health') {
          return workerChallengeAnswer(request, ${JSON.stringify(dataDirectory)}) ?? Response.json({ status: 'ok' });
        }
        if (url.pathname === '/api/search') {
          queries.push(url.searchParams.getAll('projects').flatMap(value => value.split(',')));
          return Response.json({ content: [{ type: 'text', text: 'Scoped fixture result' }] });
        }
        return new Response('Unexpected fixture route', { status: 404 });
      }});
      process.env.MEMINDEX_WORKER_PORT = String(worker.port);
      process.env.MEMINDEX_WORKER_HOST = '127.0.0.1';
      const stdinListeners = ['end', 'close', 'error'].map(event => [event, process.stdin.listeners(event)]);
      await import(${JSON.stringify(join(sourceRoot, 'src/servers/mcp-server.ts'))});
      const client = new Client({ name: 'repository-scope-concurrency', version: '1' });
      await client.connect(clientSide);
      for (const [event, before] of stdinListeners) {
        for (const listener of process.stdin.listeners(event)) {
          if (!before.includes(listener)) process.stdin.off(event, listener);
        }
      }
      const { getProjectWriteContextAsync } = await import(${JSON.stringify(join(sourceRoot, 'src/utils/project-name.ts'))});
      const prime = getProjectWriteContextAsync(${JSON.stringify(worktree)});
      const started = Date.now();
      while (!existsSync(${JSON.stringify(hit)})) {
        if (Date.now() - started > 2000) throw new Error('Repository config lookup was not reached');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const release = (async () => {
        const deadline = Date.now() + 1000;
        // The old sync reader sends its incomplete scope before the gate opens.
        // An awaiting reader reaches the timed release instead.
        while (queries.length === 0 && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        writeFileSync(${JSON.stringify(gate)}, 'released');
      })();
      const search = () => client.callTool({ name: 'search', arguments: {
        query: 'catalog concurrency fixture', project: 'catalog-admin/repair-catalog',
      }});
      const first = await search();
      await Promise.all([prime, release]);
      const second = await search();
      await client.close();
      worker.stop(true);
      process.stdout.write(JSON.stringify({ queries, errors: [first.isError === true, second.isError === true] }) + '\\n');
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ['-e', script], {
      cwd: sourceRoot, encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL',
      env: {
        ...process.env,
        PATH: `${join(root, 'shim')}${delimiter}${process.env.PATH ?? ''}`,
        HOME: join(root, 'home'), USERPROFILE: join(root, 'home'),
        CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'), CLAUDE_PROJECT_DIR: worktree,
        MEMINDEX_DATA_DIR: dataDirectory, MEMINDEX_RUNTIME: 'worker',
        MEMINDEX_WORKER_AUTOSTART: 'false', MEMINDEX_PROJECT_NAME_SOURCE: 'path',
        MEMINDEX_PROJECT_ENVIRONMENTS: '', MEMINDEX_BRANCH_MEMORY_ENABLED: 'false',
        MEMINDEX_REAL_GIT: realGit, MEMINDEX_GIT_CONFIG_HIT: hit, MEMINDEX_GIT_CONFIG_GATE: gate,
      },
    });
    expect(child.status, `${child.error ?? ''}\n${child.stderr}`).toBe(0);
    const output = JSON.parse(child.stdout.trim().split('\n').pop() ?? '') as {
      queries: string[][]; errors: boolean[];
    };
    expect(output.errors).toEqual([false, false]);
    expect(output.queries).toHaveLength(2);
    for (const scope of output.queries) {
      expect(scope).toContain('catalog');
      expect(scope).toContain('catalog-admin/repair-catalog');
    }
  }, 30000);
});
