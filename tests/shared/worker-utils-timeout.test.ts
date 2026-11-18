import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { HOOK_TIMEOUTS, defaultSessionInitRequestTimeoutMs, maxSessionInitRequestTimeoutMs } from '../../src/shared/hook-constants.js';
import '../../src/shared/paths.js';
import { identityProofFor } from '../helpers/worker-identity.js';

describe('worker-utils API timeout resolution', () => {
  const originalFetch = global.fetch;
  let tempDir: string;
  let settingsPath: string;
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  const originalTimeout = process.env.MEMINDEX_API_TIMEOUT_MS;
  const originalSessionInitTimeout = process.env.MEMINDEX_SESSION_INIT_TIMEOUT_MS;

  beforeEach(() => {
    tempDir = join(tmpdir(), `worker-timeout-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    settingsPath = join(tempDir, 'settings.json');
    process.env.MEMINDEX_DATA_DIR = tempDir;
    delete process.env.MEMINDEX_API_TIMEOUT_MS;
    delete process.env.MEMINDEX_SESSION_INIT_TIMEOUT_MS;
    mock.restore();
  });

  afterEach(() => {
    mock.restore();
    global.fetch = originalFetch;
    if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = originalDataDir;
    if (originalTimeout === undefined) delete process.env.MEMINDEX_API_TIMEOUT_MS;
    else process.env.MEMINDEX_API_TIMEOUT_MS = originalTimeout;
    if (originalSessionInitTimeout === undefined) delete process.env.MEMINDEX_SESSION_INIT_TIMEOUT_MS;
    else process.env.MEMINDEX_SESSION_INIT_TIMEOUT_MS = originalSessionInitTimeout;
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeSettings(timeout: string): void {
    const settings = SettingsDefaultsManager.getAllDefaults();
    settings.MEMINDEX_DATA_DIR = tempDir;
    settings.MEMINDEX_API_TIMEOUT_MS = timeout;
    settings.MEMINDEX_SESSION_INIT_TIMEOUT_MS = '12000';
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
  }

  it('uses settings.json timeout when no env override is present', async () => {
    writeSettings('45000');
    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();

    expect(workerUtils.getWorkerApiRequestTimeoutMs()).toBe(45000);
  });

  it('prefers env timeout over settings.json', async () => {
    writeSettings('45000');
    process.env.MEMINDEX_API_TIMEOUT_MS = '1200';

    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();

    expect(workerUtils.getWorkerApiRequestTimeoutMs()).toBe(1200);
  });

  it('warns and falls back to default when env timeout is invalid', async () => {
    writeSettings('45000');
    process.env.MEMINDEX_API_TIMEOUT_MS = '999999';

    const workerUtils = await import('../../src/shared/worker-utils.js');
    const loggerModule = await import('../../src/utils/logger.js');
    const warnSpy = spyOn(loggerModule.logger, 'warn').mockImplementation(() => {});

    workerUtils.clearPortCache();

    expect(workerUtils.getWorkerApiRequestTimeoutMs()).toBe(
      parseInt(SettingsDefaultsManager.getAllDefaults().MEMINDEX_API_TIMEOUT_MS, 10)
    );
    expect(warnSpy).toHaveBeenCalledWith(
      'SYSTEM',
      'Invalid MEMINDEX_API_TIMEOUT_MS, using default',
      expect.objectContaining({ value: '999999', min: 500, max: 300000 })
    );
  });

  it('checks readiness and the worker data folder once before a bounded worker request', async () => {
    writeSettings('45000');
    const requests: string[] = [];
    global.fetch = mock((url: string | URL | Request) => {
      requests.push(String(url));
      if (String(url).endsWith('/api/ready')) {
        return Promise.resolve(new Response(
          'event: phase\ndata: {"phase":"ready","version":"test","pid":1}\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        ));
      }
      if (new URL(String(url)).pathname === '/api/health') {
        return Promise.resolve(new Response(JSON.stringify({ status: 'ok', ...identityProofFor(String(url)) })));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true })));
    }) as unknown as typeof fetch;

    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();
    const result = await workerUtils.executeWithWorkerFallback(
      '/api/test',
      'GET',
      undefined,
      { workerStartupTimeoutMs: 2_000, timeoutMs: 2_000 },
    );

    expect(result).toEqual({ ok: true });
    expect(requests).toEqual([
      expect.stringMatching(/\/api\/ready$/),
      expect.stringMatching(/\/api\/health\?challenge=[a-f0-9]{64}$/),
      expect.stringContaining('/api/test'),
    ]);
  });

  it('uses the session-init settings timeout independently from the general API timeout (#3434)', async () => {
    const settings = SettingsDefaultsManager.getAllDefaults();
    settings.MEMINDEX_DATA_DIR = tempDir;
    settings.MEMINDEX_API_TIMEOUT_MS = '45000';
    settings.MEMINDEX_SESSION_INIT_TIMEOUT_MS = '9000';
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');

    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();

    expect(workerUtils.getSessionInitRequestTimeoutMs()).toBe(9000);
  });

  it('prefers MEMINDEX_SESSION_INIT_TIMEOUT_MS env over settings.json (#3434)', async () => {
    const settings = SettingsDefaultsManager.getAllDefaults();
    settings.MEMINDEX_DATA_DIR = tempDir;
    settings.MEMINDEX_SESSION_INIT_TIMEOUT_MS = '9000';
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
    process.env.MEMINDEX_SESSION_INIT_TIMEOUT_MS = '1500';

    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();

    expect(workerUtils.getSessionInitRequestTimeoutMs()).toBe(1500);
  });

  it('does not scale the session-init default above the host hook cap on Windows (#3434)', async () => {
    const settings = SettingsDefaultsManager.getAllDefaults();
    settings.MEMINDEX_DATA_DIR = tempDir;
    settings.MEMINDEX_SESSION_INIT_TIMEOUT_MS = String(HOOK_TIMEOUTS.SESSION_INIT_REQUEST);
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');

    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();

    expect(workerUtils.getSessionInitRequestTimeoutMs()).toBe(HOOK_TIMEOUTS.SESSION_INIT_REQUEST);
    expect(workerUtils.getSessionInitRequestTimeoutMs()).toBeLessThan(HOOK_TIMEOUTS.SESSION_INIT_HOOK_CAP);
  });

  it('cuts a longer saved session-init budget to what fits under the cap on Windows', async () => {
    const settings = SettingsDefaultsManager.getAllDefaults();
    settings.MEMINDEX_DATA_DIR = tempDir;
    settings.MEMINDEX_SESSION_INIT_TIMEOUT_MS = '10000';
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
    const workerUtils = await import('../../src/shared/worker-utils.js');
    const originalPlatform = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      workerUtils.clearPortCache();
      expect(workerUtils.getSessionInitRequestTimeoutMs()).toBe(maxSessionInitRequestTimeoutMs('win32'));
      expect(maxSessionInitRequestTimeoutMs('win32')).toBe(7000);
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      workerUtils.clearPortCache();
    }
    expect(workerUtils.getSessionInitRequestTimeoutMs()).toBe(10000);
  });

  it('rejects session-init overrides that exceed the host hook cap (#3434)', async () => {
    writeSettings('45000');
    process.env.MEMINDEX_SESSION_INIT_TIMEOUT_MS = String(HOOK_TIMEOUTS.SESSION_INIT_HOOK_CAP + 1000);

    const workerUtils = await import('../../src/shared/worker-utils.js');
    const loggerModule = await import('../../src/utils/logger.js');
    const warnSpy = spyOn(loggerModule.logger, 'warn').mockImplementation(() => {});

    workerUtils.clearPortCache();

    expect(workerUtils.getSessionInitRequestTimeoutMs()).toBe(defaultSessionInitRequestTimeoutMs());
    expect(warnSpy).toHaveBeenCalledWith(
      'SYSTEM',
      'Invalid MEMINDEX_SESSION_INIT_TIMEOUT_MS, using default',
      expect.objectContaining({
        value: String(HOOK_TIMEOUTS.SESSION_INIT_HOOK_CAP + 1000),
        max: HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX,
      })
    );
  });

  it('throws a typed WorkerRequestTimeoutError when the request deadline passes', async () => {
    const workerUtils = await import('../../src/shared/worker-utils.js');
    const { WorkerRequestTimeoutError } = await import('../../src/shared/worker-request-timeout-error.js');
    global.fetch = mock(() => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))) as unknown as typeof fetch;

    const failure = await workerUtils.fetchWithTimeout('http://127.0.0.1:37777/api/dumb-search', { method: 'POST' }, 30000)
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(WorkerRequestTimeoutError);
    expect((failure as InstanceType<typeof WorkerRequestTimeoutError>).timeoutMs).toBe(30000);
    // Existing callers still match the historical message.
    expect((failure as Error).message).toBe('Request timed out after 30000ms');
  });
});
