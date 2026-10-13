import { describe, it, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { clearServerRuntimeSettings } from '../src/npx-cli/commands/uninstall.js';
import { SERVER_RUNTIME_SETTINGS_KEYS } from '../src/npx-cli/commands/server-runtime-setup.js';

describe('clearServerRuntimeSettings', () => {
  it('includes the rotation retry marker in server cleanup', () => {
    expect(SERVER_RUNTIME_SETTINGS_KEYS).toContain('AGENT_MEM_SERVER_PREVIOUS_API_KEY_ID');
  });

  it('removes server keys from nested env while preserving root peers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mem-uninstall-settings-'));
    const settingsPath = join(dir, 'settings.json');
    try {
      writeFileSync(settingsPath, JSON.stringify({
        theme: 'dark',
        permissions: { defaultMode: 'auto' },
        env: {
          AGENT_MEM_SERVER_API_KEY: 'cmem_old',
          AGENT_MEM_SERVER_PROJECT_ID: 'project-old',
          KEEP_ME: 'yes',
        },
      }));

      clearServerRuntimeSettings(
        ['AGENT_MEM_SERVER_API_KEY', 'AGENT_MEM_SERVER_PROJECT_ID'],
        settingsPath,
      );

      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.theme).toBe('dark');
      expect(written.permissions).toEqual({ defaultMode: 'auto' });
      expect(written.env).toEqual({ KEEP_ME: 'yes' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports refusal and preserves bytes for an invalid document', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-mem-uninstall-settings-'));
    const settingsPath = join(dir, 'settings.json');
    const original = '{"AGENT_MEM_SERVER_API_KEY":"cmem_old"';
    try {
      writeFileSync(settingsPath, original);

      expect(clearServerRuntimeSettings(['AGENT_MEM_SERVER_API_KEY'], settingsPath)).toBe(false);
      expect(readFileSync(settingsPath, 'utf-8')).toBe(original);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
