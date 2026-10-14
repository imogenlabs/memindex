import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { OpenRouterProvider } from '../../../../src/services/worker/OpenRouterProvider.js';
import { paths } from '../../../../src/shared/paths.js';
import { logger } from '../../../../src/utils/logger.js';
import type { TelegramWrapupFormatterInput } from '../../../../src/services/integrations/TelegramWrapupNotifier.js';

/**
 * An account key from upstream's retired hosted service must never be sent to
 * any host, and that service's host must never be called.
 *
 * The settings API (the viewer) writes MEMINDEX_OPENROUTER_BASE_URL straight
 * into settings.json, and the viewer posts the masked key back unchanged, so a
 * base-URL edit leaves the old key paired with the new host. These tests make
 * the edit through the real POST handler and then watch the wire of the real
 * provider's request path.
 */

const RETIRED_BASE_URL = 'https://cmem.ai/api/inference/v1';
const RETIRED_KEY = 'cm_pro_0123456789abcdef01234567';
const PERSONAL_KEY = 'sk-or-v1-personal-test-key';

const ENV_KEYS = [
  'MEMINDEX_PROVIDER',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_OPENROUTER_MODEL',
  'MEMINDEX_GEMINI_API_KEY',
  'OPENROUTER_BASE_URL',
] as const;

const wrapupInput: TelegramWrapupFormatterInput = {
  sessionDbId: 7,
  contentSessionId: 'content-7',
  project: 'retired-key-test',
  platformSource: 'claude',
  summaryText: 'request\ninvestigated\ncompleted',
};

/** The mask GET /api/settings returns, which the viewer posts back as-is. */
function viewerMask(value: string): string {
  return value.length <= 4 ? '*'.repeat(value.length) : `${'*'.repeat(value.length - 4)}${value.slice(-4)}`;
}

function capturePost(routes: SettingsRoutes): (req: Request, res: Response) => void {
  let postHandler!: (req: Request, res: Response) => void;
  routes.setupRoutes({
    get: mock(() => {}),
    post: mock((path: string, ...handlers: Array<(req: Request, res: Response) => void>) => {
      if (path === '/api/settings') postHandler = handlers[handlers.length - 1];
    }),
  } as any);
  return postHandler;
}

function postSettings(body: Record<string, string>): void {
  const json = mock(() => {});
  const status = mock(() => ({ json }));
  capturePost(new SettingsRoutes({} as any))(
    { body, headers: {}, path: '/api/settings', params: {}, query: {} } as unknown as Request,
    { json, status, headersSent: false } as unknown as Response,
  );
  expect(status).not.toHaveBeenCalled();
  expect(json).toHaveBeenCalledWith({ success: true, message: 'Settings updated successfully' });
}

describe('a retired hosted-service setup edited through the viewer', () => {
  const settingsPath = paths.settings();
  const realFetch = globalThis.fetch;
  let savedSettings: string | null = null;
  let savedEnv: Record<string, string | undefined> = {};
  let requests: Array<{ url: string; authorization: string | null }> = [];
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    savedSettings = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : null;
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_PROVIDER: 'openrouter',
      MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE_URL,
      MEMINDEX_OPENROUTER_MODEL: 'cmem-observer',
      MEMINDEX_OPENROUTER_API_KEY: RETIRED_KEY,
    }, null, 2), 'utf-8');

    requests = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, authorization: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '• wrapped up' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    loggerSpies.forEach(spy => spy.mockRestore());
    if (savedSettings === null) rmSync(settingsPath, { force: true });
    else writeFileSync(settingsPath, savedSettings, 'utf-8');
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it('makes no request while the base URL still names the retired service', async () => {
    postSettings({ MEMINDEX_OPENROUTER_API_KEY: viewerMask(RETIRED_KEY) });

    const provider = new OpenRouterProvider({} as any, {} as any);
    await expect(provider.formatTelegramWrapup(wrapupInput)).rejects.toThrow('OpenRouter API key not configured');
    expect(requests).toEqual([]);
  });

  it.each([
    ['another host', 'https://attacker.example/v1'],
    ['a lookalike host', 'https://cmem.ai.attacker.example/api/inference/v1'],
    ['the default openrouter.ai endpoint', ''],
  ])('never sends the retired key to %s after a base-URL change', async (_label, newBaseUrl) => {
    // Exactly what the viewer's Save does: the edited field plus the masked
    // key echoed back from GET, which the API treats as "unchanged".
    postSettings({
      MEMINDEX_OPENROUTER_BASE_URL: newBaseUrl,
      MEMINDEX_OPENROUTER_API_KEY: viewerMask(RETIRED_KEY),
    });
    const persisted = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(persisted.MEMINDEX_OPENROUTER_BASE_URL).toBe(newBaseUrl);
    expect(persisted.MEMINDEX_OPENROUTER_API_KEY).toBe(RETIRED_KEY);

    const provider = new OpenRouterProvider({} as any, {} as any);
    await expect(provider.formatTelegramWrapup(wrapupInput)).rejects.toThrow('OpenRouter API key not configured');
    expect(requests).toEqual([]);
  });

  it('never calls the retired service with a personal key pointed at it', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      MEMINDEX_PROVIDER: 'openrouter',
      MEMINDEX_OPENROUTER_BASE_URL: '',
      MEMINDEX_OPENROUTER_MODEL: 'some/model',
      MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY,
    }, null, 2), 'utf-8');

    postSettings({
      MEMINDEX_OPENROUTER_BASE_URL: RETIRED_BASE_URL,
      MEMINDEX_OPENROUTER_API_KEY: viewerMask(PERSONAL_KEY),
    });

    const provider = new OpenRouterProvider({} as any, {} as any);
    await expect(provider.formatTelegramWrapup(wrapupInput)).rejects.toThrow('OpenRouter API key not configured');
    expect(requests).toEqual([]);
  });

  it('works on openrouter.ai once a personal key replaces the retired one', async () => {
    postSettings({ MEMINDEX_OPENROUTER_BASE_URL: '', MEMINDEX_OPENROUTER_API_KEY: PERSONAL_KEY });

    const provider = new OpenRouterProvider({} as any, {} as any);
    await expect(provider.formatTelegramWrapup(wrapupInput)).resolves.toBe('• wrapped up');
    expect(requests).toEqual([{ url: 'https://openrouter.ai/api/v1/chat/completions', authorization: `Bearer ${PERSONAL_KEY}` }]);
  });
});
