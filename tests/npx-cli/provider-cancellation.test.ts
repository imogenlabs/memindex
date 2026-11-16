import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

for (const provider of ['gemini', 'openrouter']) {
  test(`cancelling the ${provider} key prompt stops without changing settings`, () => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-cancel-'));
    const script = `
      import { mock } from 'bun:test';
      import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
      import { join } from 'node:path';
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      const cancelled = Symbol('cancel');
      mock.module('@clack/prompts', () => ({
        password: async () => cancelled,
        isCancel: value => value === cancelled,
        cancel: () => {},
        log: { info: () => {}, warn: () => {} },
      }));
      const path = join(process.env.MEMINDEX_DATA_DIR, 'settings.json');
      mkdirSync(process.env.MEMINDEX_DATA_DIR, { recursive: true });
      const before = JSON.stringify({ MEMINDEX_PROVIDER: 'codex', MEMINDEX_CODEX_MODEL: 'saved-model' });
      writeFileSync(path, before);
      const { promptProvider } = await import(${JSON.stringify(resolve('src/npx-cli/commands/install.ts'))});
      let stopped = false;
      try { await promptProvider({ provider: ${JSON.stringify(provider)} }); }
      catch (error) { stopped = /cancel/i.test(error.message); }
      console.log(JSON.stringify({ stopped, unchanged: readFileSync(path, 'utf8') === before }));
    `;
    const result = Bun.spawnSync([process.execPath, '-e', script], {
      env: { ...process.env, HOME: root, MEMINDEX_DATA_DIR: join(root, 'data'),
        MEMINDEX_ENV_FILE: join(root, '.env'), MEMINDEX_WORKER_PORT: '39600',
        MEMINDEX_GEMINI_API_KEY: '', MEMINDEX_OPENROUTER_API_KEY: '' },
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString().trim())).toEqual({ stopped: true, unchanged: true });
  });
}
