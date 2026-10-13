import { describe, it, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { applyLegacyEnvFallback, withLegacySettingKeys } from '../../src/shared/env-compat.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

describe('legacy CLAUDE_MEM_ fallback', () => {
  it('fills a missing AGENT_MEM_ variable from its CLAUDE_MEM_ twin', () => {
    const env: NodeJS.ProcessEnv = { CLAUDE_MEM_WORKER_PORT: '12345' };
    applyLegacyEnvFallback(env);
    expect(env.AGENT_MEM_WORKER_PORT).toBe('12345');
  });

  it('lets AGENT_MEM_ win when both are set', () => {
    const env: NodeJS.ProcessEnv = { CLAUDE_MEM_WORKER_PORT: '12345', AGENT_MEM_WORKER_PORT: '23456' };
    applyLegacyEnvFallback(env);
    expect(env.AGENT_MEM_WORKER_PORT).toBe('23456');
  });

  it('maps legacy keys in a settings document without overriding new ones', () => {
    const merged = withLegacySettingKeys({ CLAUDE_MEM_DATA_DIR: '/old', CLAUDE_MEM_MODE: 'a', AGENT_MEM_MODE: 'b' });
    expect(merged.AGENT_MEM_DATA_DIR).toBe('/old');
    expect(merged.AGENT_MEM_MODE).toBe('b');
  });

  it('reads a settings file that still uses CLAUDE_MEM_ keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'env-compat-'));
    try {
      const file = join(dir, 'settings.json');
      writeFileSync(file, JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '45678' }));
      const saved = process.env.AGENT_MEM_WORKER_PORT;
      delete process.env.AGENT_MEM_WORKER_PORT;
      try {
        expect(SettingsDefaultsManager.loadFromFile(file, false, { readOnly: true }).AGENT_MEM_WORKER_PORT).toBe('45678');
      } finally {
        if (saved !== undefined) process.env.AGENT_MEM_WORKER_PORT = saved;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults the worker to port 38777-range and the server to 38877-range', () => {
    expect(Number(SettingsDefaultsManager.getAllDefaults().AGENT_MEM_WORKER_PORT)).toBeGreaterThanOrEqual(38700);
    expect(SettingsDefaultsManager.getAllDefaults().AGENT_MEM_SERVER_URL).toMatch(/:38\d{3}$/);
  });
});

describe('settings writes adopt legacy keys', () => {
  it('moves CLAUDE_MEM_ keys under AGENT_MEM_ names so a delete cannot leave one behind', async () => {
    const { updateSettingsDocument } = await import('../../src/shared/settings-document.js');
    const dir = mkdtempSync(join(tmpdir(), 'env-compat-write-'));
    try {
      const file = join(dir, 'settings.json');
      writeFileSync(file, JSON.stringify({ CLAUDE_MEM_SERVER_PREVIOUS_API_KEY_ID: 'old', CLAUDE_MEM_MODE: 'code' }));
      const result = updateSettingsDocument(file, {}, {}, (target) => { delete target.AGENT_MEM_SERVER_PREVIOUS_API_KEY_ID; });
      expect(result.status).toBe('updated');
      expect(result.document).toEqual({ AGENT_MEM_MODE: 'code' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
