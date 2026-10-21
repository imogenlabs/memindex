import { describe, it, expect, mock, beforeEach, afterAll } from 'bun:test';

import * as realHookSettings from '../../src/shared/hook-settings.js';
import * as realLogger from '../../src/utils/logger.js';
const realHookSettingsSnapshot = { ...realHookSettings };
const realLoggerSnapshot = { ...realLogger };

let mockSettings: Record<string, string> = {};

mock.module('../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => ({ ...mockSettings }),
}));

const warnLogs: Array<{ msg: string; details?: unknown }> = [];
mock.module('../../src/utils/logger.js', () => ({
  logger: {
    warn: (_component: string, msg: string, details?: unknown) => {
      warnLogs.push({ msg, details });
    },
    info: () => {},
    debug: () => {},
    error: () => {},
    failure: () => {},
    dataIn: () => {},
    formatTool: () => '',
  },
}));

afterAll(() => {
  mock.module('../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../src/utils/logger.js', () => realLoggerSnapshot);
});

import {
  resolveRuntimeContext,
  selectRuntime,
  buildServerContext,
  logServerFallback,
} from '../../src/services/hooks/runtime-selector.js';

describe('runtime-selector', () => {
  beforeEach(() => {
    mockSettings = {
      MEMINDEX_RUNTIME: 'worker',
      MEMINDEX_SERVER_URL: '',
      MEMINDEX_SERVER_API_KEY: '',
      MEMINDEX_SERVER_PROJECT_ID: '',
      MEMINDEX_SERVER_BETA_URL: '',
      MEMINDEX_SERVER_BETA_API_KEY: '',
      MEMINDEX_SERVER_BETA_PROJECT_ID: '',
    };
    warnLogs.length = 0;
  });

  it('selectRuntime defaults to worker', () => {
    expect(selectRuntime()).toBe('worker');
  });

  it("selectRuntime returns 'server' when MEMINDEX_RUNTIME='server' (canonical)", () => {
    mockSettings.MEMINDEX_RUNTIME = 'server';
    expect(selectRuntime()).toBe('server');
  });

  it("selectRuntime returns 'server' when MEMINDEX_RUNTIME='server-beta' (legacy back-compat)", () => {
    mockSettings.MEMINDEX_RUNTIME = 'server-beta';
    expect(selectRuntime()).toBe('server');
  });

  it('selectRuntime returns worker for unknown values', () => {
    mockSettings.MEMINDEX_RUNTIME = 'something-else';
    expect(selectRuntime()).toBe('worker');
  });

  it('selectRuntime accepts mixed case / whitespace', () => {
    mockSettings.MEMINDEX_RUNTIME = '  SERVER  ';
    expect(selectRuntime()).toBe('server');
    mockSettings.MEMINDEX_RUNTIME = '  Server-Beta  ';
    expect(selectRuntime()).toBe('server');
  });

  it('resolveRuntimeContext returns worker when runtime=worker', () => {
    const ctx = resolveRuntimeContext();
    expect(ctx.runtime).toBe('worker');
  });

  it('resolveRuntimeContext falls back to worker when api key is missing', () => {
    mockSettings.MEMINDEX_RUNTIME = 'server';
    mockSettings.MEMINDEX_SERVER_URL = 'http://localhost:1234';
    mockSettings.MEMINDEX_SERVER_PROJECT_ID = 'p1';
    const ctx = resolveRuntimeContext();
    expect(ctx.runtime).toBe('worker');
    expect(warnLogs.some(l => l.msg.includes('missing_api_key'))).toBe(true);
  });

  it("resolveRuntimeContext returns 'server' context when canonical keys are configured", () => {
    mockSettings.MEMINDEX_RUNTIME = 'server';
    mockSettings.MEMINDEX_SERVER_URL = 'http://localhost:1234';
    mockSettings.MEMINDEX_SERVER_API_KEY = 'cmem_xyz';
    mockSettings.MEMINDEX_SERVER_PROJECT_ID = 'project-uuid';
    const ctx = resolveRuntimeContext();
    expect(ctx.runtime).toBe('server');
    if (ctx.runtime === 'server') {
      expect(ctx.projectId).toBe('project-uuid');
      expect(ctx.serverBaseUrl).toBe('http://localhost:1234');
    }
  });

  it("resolveRuntimeContext returns 'server' context when legacy MEMINDEX_RUNTIME='server-beta' + legacy *_BETA_* keys are configured", () => {
    mockSettings.MEMINDEX_RUNTIME = 'server-beta';
    mockSettings.MEMINDEX_SERVER_BETA_URL = 'http://legacy.example:9999';
    mockSettings.MEMINDEX_SERVER_BETA_API_KEY = 'legacy_key';
    mockSettings.MEMINDEX_SERVER_BETA_PROJECT_ID = 'legacy-project';
    const ctx = resolveRuntimeContext();
    expect(ctx.runtime).toBe('server');
    if (ctx.runtime === 'server') {
      expect(ctx.projectId).toBe('legacy-project');
      expect(ctx.serverBaseUrl).toBe('http://legacy.example:9999');
    }
  });

  it('buildServerContext prefers new keys when both are set', () => {
    mockSettings.MEMINDEX_SERVER_URL = 'http://new.example:1111';
    mockSettings.MEMINDEX_SERVER_API_KEY = 'new_key';
    mockSettings.MEMINDEX_SERVER_PROJECT_ID = 'new-project';
    mockSettings.MEMINDEX_SERVER_BETA_URL = 'http://old.example:9999';
    mockSettings.MEMINDEX_SERVER_BETA_API_KEY = 'old_key';
    mockSettings.MEMINDEX_SERVER_BETA_PROJECT_ID = 'old-project';
    const ctx = buildServerContext();
    expect(ctx).not.toBeNull();
    if (ctx) {
      expect(ctx.serverBaseUrl).toBe('http://new.example:1111');
      expect(ctx.projectId).toBe('new-project');
    }
  });

  it('buildServerContext falls back to legacy *_BETA_* keys when new keys are unset', () => {
    mockSettings.MEMINDEX_SERVER_BETA_URL = 'http://legacy.example:9999';
    mockSettings.MEMINDEX_SERVER_BETA_API_KEY = 'legacy_key';
    mockSettings.MEMINDEX_SERVER_BETA_PROJECT_ID = 'legacy-project';
    const ctx = buildServerContext();
    expect(ctx).not.toBeNull();
    if (ctx) {
      expect(ctx.serverBaseUrl).toBe('http://legacy.example:9999');
      expect(ctx.projectId).toBe('legacy-project');
      expect(ctx.runtime).toBe('server');
    }
  });

  it('buildServerContext returns null when project id missing on both new and legacy keys', () => {
    mockSettings.MEMINDEX_RUNTIME = 'server';
    mockSettings.MEMINDEX_SERVER_URL = 'http://localhost:1234';
    mockSettings.MEMINDEX_SERVER_API_KEY = 'cmem_xyz';
    expect(buildServerContext()).toBeNull();
    expect(warnLogs.some(l => l.msg.includes('missing_project_id'))).toBe(true);
  });

  it('logServerFallback emits a stable WARN code', () => {
    logServerFallback('transport', { route: '/v1/events' });
    const matched = warnLogs.find(l => l.msg.includes('[server-fallback]'));
    expect(matched).toBeDefined();
    expect(matched?.msg).toContain('reason=transport');
  });

  it('flips worker <-> server when the setting changes (no reinstall)', () => {
    mockSettings.MEMINDEX_RUNTIME = 'worker';
    expect(resolveRuntimeContext().runtime).toBe('worker');

    mockSettings.MEMINDEX_RUNTIME = 'server-beta';
    mockSettings.MEMINDEX_SERVER_BETA_URL = 'http://localhost:9999';
    mockSettings.MEMINDEX_SERVER_BETA_API_KEY = 'cmem_flip';
    mockSettings.MEMINDEX_SERVER_BETA_PROJECT_ID = 'proj-flip';
    const flipped = resolveRuntimeContext();
    expect(flipped.runtime).toBe('server');
    if (flipped.runtime === 'server') {
      expect(flipped.serverBaseUrl).toBe('http://localhost:9999');
    }

    mockSettings.MEMINDEX_RUNTIME = 'worker';
    expect(resolveRuntimeContext().runtime).toBe('worker');
  });
});
