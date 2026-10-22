import { describe, it, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { applyLegacyEnvFallback, legacyNamesOf, withLegacySettingKeys } from '../../src/shared/env-compat.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

function readPortFromSettingsFile(document: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'env-compat-'));
  try {
    const file = join(dir, 'settings.json');
    writeFileSync(file, JSON.stringify(document));
    const saved = process.env.MEMINDEX_WORKER_PORT;
    delete process.env.MEMINDEX_WORKER_PORT;
    try {
      return SettingsDefaultsManager.loadFromFile(file, false, { readOnly: true }).MEMINDEX_WORKER_PORT;
    } finally {
      if (saved !== undefined) process.env.MEMINDEX_WORKER_PORT = saved;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('older-prefix fallback: MEMINDEX_, then AGENT_MEM_', () => {
  it('fills a missing MEMINDEX_ variable from its AGENT_MEM_ twin', () => {
    const env: NodeJS.ProcessEnv = { AGENT_MEM_WORKER_PORT: '34567' };
    applyLegacyEnvFallback(env);
    expect(env.MEMINDEX_WORKER_PORT).toBe('34567');
  });

  it('lets MEMINDEX_ win over the older prefix', () => {
    const env: NodeJS.ProcessEnv = {
      AGENT_MEM_WORKER_PORT: '34567',
      MEMINDEX_WORKER_PORT: '23456',
    };
    applyLegacyEnvFallback(env);
    expect(env.MEMINDEX_WORKER_PORT).toBe('23456');
  });

  it('maps older keys in a settings document without overriding newer ones', () => {
    const merged = withLegacySettingKeys({
      AGENT_MEM_DATA_DIR: '/agent',
      AGENT_MEM_MODE: 'b',
      MEMINDEX_MODE: 'c',
    });
    expect(merged.MEMINDEX_DATA_DIR).toBe('/agent');
    expect(merged.MEMINDEX_MODE).toBe('c');
  });

  it('names the older spelling of a key', () => {
    expect(legacyNamesOf('MEMINDEX_LOG_LEVEL')).toEqual(['AGENT_MEM_LOG_LEVEL']);
    expect(legacyNamesOf('OTHER_LOG_LEVEL')).toEqual([]);
  });

  it('reads a settings file that still uses AGENT_MEM_ keys', () => {
    expect(readPortFromSettingsFile({ AGENT_MEM_WORKER_PORT: '45679' })).toBe('45679');
  });

  it('defaults the worker to port 38777-range and the server to 38877-range', () => {
    expect(Number(SettingsDefaultsManager.getAllDefaults().MEMINDEX_WORKER_PORT)).toBeGreaterThanOrEqual(38700);
    expect(SettingsDefaultsManager.getAllDefaults().MEMINDEX_SERVER_URL).toMatch(/:38\d{3}$/);
  });
});

describe('settings writes adopt older keys', () => {
  it('moves AGENT_MEM_ keys under MEMINDEX_ names so a delete cannot leave one behind', async () => {
    const { updateSettingsDocument } = await import('../../src/shared/settings-document.js');
    const dir = mkdtempSync(join(tmpdir(), 'env-compat-write-'));
    try {
      const file = join(dir, 'settings.json');
      writeFileSync(file, JSON.stringify({
        AGENT_MEM_SERVER_PREVIOUS_API_KEY_ID: 'older',
        AGENT_MEM_MODE: 'code',
        AGENT_MEM_PROJECT_NAME_SOURCE: 'git',
      }));
      const result = updateSettingsDocument(file, {}, {}, (target) => { delete target.MEMINDEX_SERVER_PREVIOUS_API_KEY_ID; });
      expect(result.status).toBe('updated');
      expect(result.document).toEqual({ MEMINDEX_MODE: 'code', MEMINDEX_PROJECT_NAME_SOURCE: 'git' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
