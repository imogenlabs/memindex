import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir, userInfo } from 'os';
import { join } from 'path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { clearPortCache, getWorkerPort } from '../../src/shared/worker-utils.js';
import {
  ISOLATED_IDLE_EXIT_SEC,
  defaultWorkerPort,
  isIsolatedHome,
  isolatedWorkerPort,
  matchWorkerDataDir,
  userWorkerPort,
} from '../../src/shared/worker-isolation.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'worker-isolation-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('worker isolation for test and temporary homes', () => {
  it('treats the test runner, and any home under the temp folder, as isolated', () => {
    expect(isIsolatedHome({ MEMINDEX_TEST_FORBIDDEN_DATA_DIR: '/nowhere/.memindex' }, userInfo().homedir)).toBe(true);
    expect(isIsolatedHome({}, join(root, 'home'))).toBe(true);
    expect(isIsolatedHome({ MEMINDEX_DATA_DIR: join(root, 'data') }, userInfo().homedir)).toBe(true);
  });

  it('leaves the account home and its ~/.memindex alone', () => {
    expect(isIsolatedHome({}, userInfo().homedir)).toBe(false);
    expect(defaultWorkerPort({}, userInfo().homedir)).toBe(userWorkerPort());
  });

  it('gives a temporary home its own port, never the user one, and the same port every time', () => {
    const home = join(root, 'home');
    const port = defaultWorkerPort({}, home);
    expect(port).not.toBe(userWorkerPort());
    expect(port).toBeGreaterThanOrEqual(40000);
    expect(port).toBeLessThan(49000);
    expect(port).toBe(isolatedWorkerPort(join(home, '.memindex')));
    expect(defaultWorkerPort({}, home)).toBe(port);
  });

  it('writes the own port and an idle exit into the settings a test home creates', () => {
    const settingsPath = join(root, 'settings.json');
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath, false);
    expect(Number(settings.MEMINDEX_WORKER_PORT)).not.toBe(userWorkerPort());
    expect(Number(settings.MEMINDEX_WORKER_PORT)).toBeGreaterThanOrEqual(40000);
    expect(settings.MEMINDEX_IDLE_EXIT_SEC).toBe(ISOLATED_IDLE_EXIT_SEC);
    const persisted = SettingsDefaultsManager.loadFromFile(settingsPath, false);
    expect(persisted.MEMINDEX_WORKER_PORT).toBe(settings.MEMINDEX_WORKER_PORT);
  });
});

describe('getWorkerPort in a test home', () => {
  const saved = { dataDir: process.env.MEMINDEX_DATA_DIR, port: process.env.MEMINDEX_WORKER_PORT };

  afterEach(() => {
    process.env.MEMINDEX_DATA_DIR = saved.dataDir;
    if (saved.port === undefined) delete process.env.MEMINDEX_WORKER_PORT;
    else process.env.MEMINDEX_WORKER_PORT = saved.port;
    clearPortCache();
  });

  it('refuses the user port even when copied settings or the environment name it', () => {
    process.env.MEMINDEX_DATA_DIR = root;
    delete process.env.MEMINDEX_WORKER_PORT;
    writeFileSync(join(root, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: String(userWorkerPort()) }));
    clearPortCache();
    expect(getWorkerPort()).toBe(isolatedWorkerPort(root));

    process.env.MEMINDEX_WORKER_PORT = String(userWorkerPort());
    clearPortCache();
    expect(getWorkerPort()).toBe(isolatedWorkerPort(root));
  });

  it('keeps any other port a test asks for', () => {
    process.env.MEMINDEX_DATA_DIR = root;
    process.env.MEMINDEX_WORKER_PORT = '45123';
    clearPortCache();
    expect(getWorkerPort()).toBe(45123);
  });
});

describe('matchWorkerDataDir', () => {
  it('matches the same folder through a symlink and flags a different one as foreign', () => {
    const data = join(root, 'data');
    mkdirSync(data);
    symlinkSync(data, join(root, 'link'));
    expect(matchWorkerDataDir(join(root, 'link'), data)).toBe('same');
    expect(matchWorkerDataDir(join(root, 'other'), data)).toBe('foreign');
  });

  it('cannot tell when the worker does not report a folder', () => {
    expect(matchWorkerDataDir(undefined, root)).toBe('unknown');
    expect(matchWorkerDataDir('', root)).toBe('unknown');
  });
});
