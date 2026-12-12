import { describe, it, expect, beforeEach, afterAll, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

const fixtureRoot = mkdtempSync(join(process.cwd(), '.tmp-chroma-ssl-'));

import * as realSettingsDefaultsManager from '../../../src/shared/SettingsDefaultsManager.js';
import * as realPaths from '../../../src/shared/paths.js';
import * as realLogger from '../../../src/utils/logger.js';
import * as realSdkClientStdio from '@modelcontextprotocol/sdk/client/stdio.js';
import * as realSdkClientIndex from '@modelcontextprotocol/sdk/client/index.js';
const realSettingsSnapshot = { ...realSettingsDefaultsManager };
const realPathsSnapshot = { ...realPaths };
const realLoggerSnapshot = { ...realLogger };
const realSdkClientStdioSnapshot = { ...realSdkClientStdio };
const realSdkClientIndexSnapshot = { ...realSdkClientIndex };
const realChildProcess = require('node:child_process');
const settingCases = [
  ['MEMINDEX_CHROMA_HOST', '--host', '127.0.0.1', 'chroma.example.test'],
  ['MEMINDEX_CHROMA_PORT', '--port', '8000', '9123'],
  ['MEMINDEX_CHROMA_TENANT', '--tenant', 'default_tenant', 'team-memory'],
  ['MEMINDEX_CHROMA_DATABASE', '--database', 'default_database', 'project-memory'],
  ['MEMINDEX_PYTHON_VERSION', '--python', '3.13', '3.12'],
] as const;
const savedSettingEnv = Object.fromEntries(settingCases.map(([key]) => [key, process.env[key]]));
const savedUvCacheDir = process.env.UV_CACHE_DIR;

let currentSettings: Record<string, string> = {};
const loggedInfo: unknown[][] = [];

let capturedTransportOpts: { command: string; args: string[]; env: Record<string, string> } | null = null;

class FakeChildProcess extends EventEmitter {
  pid = 200_000;
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;

  finish(code: number | null): void {
    this.exitCode = code;
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, null);
  }

  kill(): boolean {
    this.finish(null);
    return true;
  }
}

mock.module('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: class FakeTransport {
    onclose: (() => void) | null = null;
    stderr = new PassThrough();
    constructor(opts: { command: string; args: string[]; env: Record<string, string> }) {
      capturedTransportOpts = { command: opts.command, args: opts.args, env: opts.env };
    }
    async close() {}
  },
}));

mock.module('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class FakeClient {
    constructor() {}
    async connect() {}
    async callTool() {
      return { content: [{ type: 'text', text: '{}' }] };
    }
    async close() {}
  },
}));

mock.module('../../../src/shared/SettingsDefaultsManager.js', () => ({
  SettingsDefaultsManager: {
    get: (key: string) => currentSettings[key] ?? '',
    getInt: () => 0,
    loadFromFile: () => {
      const settingsPath = join(fixtureRoot, 'settings.json');
      writeFileSync(settingsPath, JSON.stringify(currentSettings));
      return realSettingsSnapshot.SettingsDefaultsManager.loadFromFile(settingsPath);
    },
  },
}));

mock.module('../../../src/shared/paths.js', () => ({
  USER_SETTINGS_PATH: join(fixtureRoot, 'settings.json'),
  paths: {
    chroma: () => join(fixtureRoot, 'chroma'),
    combinedCerts: () => join(fixtureRoot, 'combined-certs.pem'),
  },
}));

mock.module('../../../src/utils/logger.js', () => ({
  logger: {
    info: (...args: unknown[]) => { loggedInfo.push(args); },
    debug: () => {},
    warn: () => {},
    error: () => {},
    failure: () => {},
  },
}));

mock.module('child_process', () => {
  const original = require('node:child_process');
  return {
    ...original,
    spawn: () => {
      const child = new FakeChildProcess();
      queueMicrotask(() => child.finish(0));
      return child;
    },
    execSync: () => '',
  };
});

import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { forceBuiltInVectorSearchForTesting } from '../../../src/services/sync/native-vector/backend.js';

forceBuiltInVectorSearchForTesting(false);

afterAll(async () => {
  forceBuiltInVectorSearchForTesting(null);
  await ChromaMcpManager.reset();
  await ChromaMcpManager.waitForUvBuildsScratchSweepForTesting();
  ChromaMcpManager.setUvxAvailabilityProbeForTesting(null);
  ChromaMcpManager.setNiceAvailabilityProbeForTesting(null);
  mock.module('../../../src/shared/SettingsDefaultsManager.js', () => realSettingsSnapshot);
  mock.module('../../../src/shared/paths.js', () => realPathsSnapshot);
  mock.module('../../../src/utils/logger.js', () => realLoggerSnapshot);
  mock.module('child_process', () => realChildProcess);
  mock.module('@modelcontextprotocol/sdk/client/stdio.js', () => realSdkClientStdioSnapshot);
  mock.module('@modelcontextprotocol/sdk/client/index.js', () => realSdkClientIndexSnapshot);
  for (const [key, value] of Object.entries(savedSettingEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (savedUvCacheDir === undefined) delete process.env.UV_CACHE_DIR;
  else process.env.UV_CACHE_DIR = savedUvCacheDir;
  if (savedUvExcludeNewer === undefined) delete process.env.UV_EXCLUDE_NEWER;
  else process.env.UV_EXCLUDE_NEWER = savedUvExcludeNewer;
  removeTree(fixtureRoot, process.cwd());
});

function expectLauncherPrefixBeforeMode(args: string[], mode: 'http' | 'persistent') {
  const fromIdx = args.indexOf('--from');
  expect(fromIdx).toBeGreaterThan(-1);
  expect(args[fromIdx + 1]).toBe('chroma-mcp==0.2.6');
  expect(args[fromIdx + 2]).toBe('chroma-mcp');
  expect(args[fromIdx + 3]).toBe('--client-type');
  expect(args[fromIdx + 4]).toBe(mode);
  expect(args.filter(arg => arg === 'chromadb==1.5.9')).toHaveLength(1);
  expect(args.slice(0, fromIdx)).toEqual([
    '--python', '3.13',
    '--with', 'onnxruntime>=1.20',
    '--with', 'protobuf<7',
    '--with', 'chromadb==1.5.9',
    '--with', 'pydantic<2.14',
    '--exclude-newer', '2026-11-25T00:00:00Z',
  ]);
}

async function assertSslFlag(sslSetting: string | undefined, expectedValue: string) {
  currentSettings = { MEMINDEX_CHROMA_MODE: 'remote' };
  if (sslSetting !== undefined) currentSettings.MEMINDEX_CHROMA_SSL = sslSetting;

  await mgr.callTool('chroma_list_collections', {});

  expect(capturedTransportOpts).not.toBeNull();
  expectLauncherPrefixBeforeMode(capturedTransportOpts!.args, 'http');
  const sslIdx = capturedTransportOpts!.args.indexOf('--ssl');
  expect(sslIdx).not.toBe(-1);
  expect(capturedTransportOpts!.args[sslIdx + 1]).toBe(expectedValue);
}

let mgr: ChromaMcpManager;
const savedUvExcludeNewer = process.env.UV_EXCLUDE_NEWER;

describe('ChromaMcpManager SSL flag regression (#1286)', () => {
  it('keeps a remote API key out of argv and passes it through the child environment', async () => {
    currentSettings = { MEMINDEX_CHROMA_MODE: 'remote', MEMINDEX_CHROMA_API_KEY: 'chroma-test-credential' };
    await mgr.callTool('chroma_list_collections', {});
    expect(capturedTransportOpts!.args).not.toContain('--api-key');
    expect(capturedTransportOpts!.args.join(' ')).not.toContain('chroma-test-credential');
    expect(capturedTransportOpts!.env.CHROMA_API_KEY).toBe('chroma-test-credential');
  });

  it('keeps the remote API key out of connection log context', async () => {
    currentSettings = { MEMINDEX_CHROMA_MODE: 'remote', MEMINDEX_CHROMA_API_KEY: 'chroma-test-credential' };
    await mgr.callTool('chroma_list_collections', {});
    expect(loggedInfo.some(args => args[1] === 'Connecting to chroma-mcp via MCP stdio')).toBe(true);
    expect(JSON.stringify(loggedInfo)).not.toContain('chroma-test-credential');
  });

  beforeEach(async () => {
    await ChromaMcpManager.reset();
    capturedTransportOpts = null;
    currentSettings = {};
    loggedInfo.length = 0;
    for (const [key] of settingCases) delete process.env[key];
    // An exported UV_EXCLUDE_NEWER makes the launcher omit --exclude-newer.
    delete process.env.UV_EXCLUDE_NEWER;
    process.env.UV_CACHE_DIR = join(fixtureRoot, 'uv-cache');
    ChromaMcpManager.setUvxAvailabilityProbeForTesting(() => true);
    ChromaMcpManager.setNiceAvailabilityProbeForTesting(() => false);
    mgr = ChromaMcpManager.getInstance();
  });

  it('emits --ssl false when MEMINDEX_CHROMA_SSL=false', async () => {
    await assertSslFlag('false', 'false');
  });

  it('emits --ssl true when MEMINDEX_CHROMA_SSL=true', async () => {
    await assertSslFlag('true', 'true');
  });

  it('defaults --ssl false when MEMINDEX_CHROMA_SSL is not set', async () => {
    await assertSslFlag(undefined, 'false');
  });

  it('omits --ssl entirely in local mode', async () => {
    currentSettings = {
      MEMINDEX_CHROMA_MODE: 'local',
    };

    await mgr.callTool('chroma_list_collections', {});

    expect(capturedTransportOpts).not.toBeNull();
    const args = capturedTransportOpts!.args;
    expect(args).not.toContain('--ssl');
    expectLauncherPrefixBeforeMode(args, 'persistent');
    expect(args).toContain('--client-type');
    expect(args[args.indexOf('--client-type') + 1]).toBe('persistent');
  });

  it('pins chromadb exactly once before --from in remote and local modes', async () => {
    currentSettings = { MEMINDEX_CHROMA_MODE: 'remote' };
    await mgr.callTool('chroma_list_collections', {});
    expectLauncherPrefixBeforeMode(capturedTransportOpts!.args, 'http');

    await ChromaMcpManager.reset();
    capturedTransportOpts = null;
    currentSettings = { MEMINDEX_CHROMA_MODE: 'local' };
    mgr = ChromaMcpManager.getInstance();
    await mgr.callTool('chroma_list_collections', {});
    expectLauncherPrefixBeforeMode(capturedTransportOpts!.args, 'persistent');
  });

  it('caps pydantic below 2.14 before --from in remote and local modes (#4593)', async () => {
    for (const [mode, clientType] of [['remote', 'http'], ['local', 'persistent']] as const) {
      await ChromaMcpManager.reset();
      capturedTransportOpts = null;
      currentSettings = { MEMINDEX_CHROMA_MODE: mode };
      mgr = ChromaMcpManager.getInstance();
      await mgr.callTool('chroma_list_collections', {});

      const args = capturedTransportOpts!.args;
      const capIdx = args.indexOf('pydantic<2.14');
      expect(capIdx).toBeGreaterThan(0);
      expect(args[capIdx - 1]).toBe('--with');
      expect(capIdx).toBeLessThan(args.indexOf('--from'));
      expect(args[args.indexOf('--client-type') + 1]).toBe(clientType);
    }
  });

  for (const [key, flag, defaultValue, override] of settingCases) {
    it(`${key} sends its default and file/environment overrides to the Chroma transport`, async () => {
      expect(realSettingsSnapshot.SettingsDefaultsManager.getAllDefaults()[key]).toBe(defaultValue);
      currentSettings = { MEMINDEX_CHROMA_MODE: 'remote' };
      await mgr.callTool('chroma_list_collections', {});
      const defaultArgs = capturedTransportOpts!.args;
      if (flag === '--tenant' || flag === '--database') {
        expect(defaultArgs).not.toContain(flag);
      } else {
        expect(defaultArgs[defaultArgs.indexOf(flag) + 1]).toBe(defaultValue);
      }

      for (const source of ['file', 'environment']) {
        await ChromaMcpManager.reset();
        capturedTransportOpts = null;
        currentSettings = { MEMINDEX_CHROMA_MODE: 'remote' };
        if (source === 'file') currentSettings[key] = override;
        else process.env[key] = override;
        mgr = ChromaMcpManager.getInstance();
        await mgr.callTool('chroma_list_collections', {});
        const args = capturedTransportOpts!.args;
        expect(args).toContain(flag);
        expect(args[args.indexOf(flag) + 1]).toBe(override);
        expect(args[args.indexOf('--client-type') + 1]).toBe('http');
      }
    });
  }
});
