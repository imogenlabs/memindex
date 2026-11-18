import { describe, expect, it } from 'bun:test';
import { SettingsRoutes } from '../../src/services/worker/http/routes/SettingsRoutes.js';
import type { SettingsManager } from '../../src/services/worker/SettingsManager.js';

type SettingsValidator = {
  validateSettings(settings: Record<string, string>): { valid: boolean; error?: string };
};


describe('SettingsRoutes openai-compatible validation', () => {
  const routes = () => new SettingsRoutes({} as SettingsManager) as unknown as SettingsValidator;


  it('never rejects a whole save over an unknown preset id (the worker reads it as custom)', () => {
    expect(routes().validateSettings({ MEMINDEX_OPENAI_COMPAT_PRESET: 'nvidia-nimm' }).valid).toBe(true);
  });
});
