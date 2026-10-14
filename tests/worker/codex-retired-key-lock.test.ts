// Contract: an account key left over from upstream's retired hosted service is
// never sent anywhere. Codex authenticates with the user's own ChatGPT login
// through the Codex CLI, so no Codex path may carry that key: not the
// app-server child's environment, not a request, and not the settings written
// when Codex is selected, which must leave the saved configuration as it was
// for a switch back.
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { buildCodexAppServerEnv } from '../../src/services/worker/CodexAppServerClient.js';
import { CodexProvider } from '../../src/services/worker/CodexProvider.js';
import { SettingsRoutes } from '../../src/services/worker/http/routes/SettingsRoutes.js';
import { paths } from '../../src/shared/paths.js';

const RETIRED_KEY = 'cm_pro_0123456789abcdef01234567';
const RETIRED_URL = 'https://cmem.ai/api/v1';

function postSettings(body: Record<string, unknown>): ReturnType<typeof mock> {
  let handler!: (req: Request, res: Response) => void;
  const app: any = {
    get: mock(() => {}),
    post: mock((path: string, ...handlers: Array<(req: Request, res: Response) => void>) => {
      if (path === '/api/settings') handler = handlers[handlers.length - 1];
    }),
  };
  new SettingsRoutes({} as any).setupRoutes(app);
  const json = mock(() => {});
  const res = { json, status: mock(() => ({ json })), headersSent: false } as unknown as Response;
  handler({ body, path: '/api/settings', params: {}, query: {}, headers: {} } as Request, res);
  return json;
}

describe('Codex never carries a retired hosted-service key', () => {
  const settingsPath = paths.settings();
  let prior: string | undefined;
  let savedProvider: string | undefined;

  beforeEach(() => {
    prior = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : undefined;
    savedProvider = process.env.MEMINDEX_PROVIDER;
    delete process.env.MEMINDEX_PROVIDER;
    // A Pro install: memory on the gateway, with its account-delivered key.
    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_PROVIDER: 'openrouter',
      MEMINDEX_OPENROUTER_BASE_URL: RETIRED_URL,
      MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
    }));
  });

  afterEach(() => {
    if (prior === undefined) rmSync(settingsPath, { force: true });
    else writeFileSync(settingsPath, prior, 'utf-8');
    if (savedProvider === undefined) delete process.env.MEMINDEX_PROVIDER;
    else process.env.MEMINDEX_PROVIDER = savedProvider;
  });

  it('gives the app-server child no memindex or provider credential from the environment', () => {
    const env = buildCodexAppServerEnv({
      PATH: '/usr/bin',
      HOME: '/home/user',
      MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
      MEMINDEX_OPENROUTER_BASE_URL: RETIRED_URL,
      OPENROUTER_API_KEY: RETIRED_KEY,
      OPENAI_API_KEY: RETIRED_KEY,
      ANTHROPIC_API_KEY: RETIRED_KEY,
    }, join('/private', 'codex-home'));
    expect(Object.values(env)).not.toContain(RETIRED_KEY);
    expect(Object.keys(env).sort()).toEqual(['CODEX_HOME', 'HOME', 'PATH']);
  });

  it('sends no memindex credential with a Codex request, whatever the gateway settings hold', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_PROVIDER: 'codex',
      MEMINDEX_OPENROUTER_BASE_URL: RETIRED_URL,
      MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
    }));
    const provider = new CodexProvider(null as any, null as any) as any;
    const config = provider.getConfig();
    expect(JSON.stringify(config)).not.toContain(RETIRED_KEY);
    const runTurn = mock(async (_options: unknown) => ({ content: 'ok' }));
    for (const client of provider.appServer.clients) client.runTurn = runTurn;
    await provider.query([{ role: 'user', content: 'observe' }], config);
    expect(runTurn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(runTurn.mock.calls[0][0])).not.toContain(RETIRED_KEY);
  });

  it('selecting Codex in the viewer keeps the gateway configuration untouched for a switch back', () => {
    const json = postSettings({ MEMINDEX_PROVIDER: 'codex', MEMINDEX_CODEX_MODEL: 'gpt-6-luna' });
    expect(json).toHaveBeenCalledWith({ success: true, message: 'Settings updated successfully' });
    const persisted = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    const flat = { ...persisted, ...(persisted.env ?? {}) };
    expect(flat.MEMINDEX_PROVIDER).toBe('codex');
    expect(flat.MEMINDEX_OPENROUTER_BASE_URL).toBe(RETIRED_URL);
    expect(flat.MEMINDEX_OPENROUTER_API_KEY).toBe(RETIRED_KEY);
    // The key was not copied into any Codex setting.
    for (const [key, value] of Object.entries(flat)) {
      if (key.startsWith('MEMINDEX_CODEX_')) expect(value).not.toBe(RETIRED_KEY);
    }
  });

  it('the installer\'s --provider codex branch writes only the provider and the model', () => {
    const installSource = readFileSync(join(__dirname, '..', '..', 'src', 'npx-cli', 'commands', 'install.ts'), 'utf-8');
    const start = installSource.indexOf("if (selectedProvider === 'codex') {");
    expect(start).toBeGreaterThan(-1);
    const branch = installSource.slice(start, installSource.indexOf("return 'codex';", start));
    const written = branch.slice(branch.indexOf('mergeSettings({'), branch.indexOf('});', branch.indexOf('mergeSettings({')));
    expect(written).toContain("MEMINDEX_PROVIDER: 'codex'");
    expect(written).toContain('MEMINDEX_CODEX_MODEL');
    expect(written).not.toMatch(/OPENROUTER|PRO_|API_KEY|BASE_URL/);
  });
});
