import { afterEach, expect, it, mock } from 'bun:test';
import { readFileSync, writeFileSync } from 'fs';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { paths } from '../../../../src/shared/paths.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';

const settingsPath = paths.settings();
SettingsDefaultsManager.loadFromFile(settingsPath);
const previous = readFileSync(settingsPath, 'utf8');
afterEach(() => writeFileSync(settingsPath, previous));

for (const [key, original, replacement] of [
  ['MEMINDEX_DATA_DIR', '/tmp/original-memory', '/tmp/redirected-memory'],
  ['MEMINDEX_WORKER_HOST', '127.0.0.1', '0.0.0.0'],
]) {
  it(`keeps file-only ${key} unchanged while saving an ordinary setting`, () => {
    writeFileSync(settingsPath, JSON.stringify({ [key]: original, MEMINDEX_LOG_LEVEL: 'INFO' }));
    let handler: any;
    new SettingsRoutes({} as any).setupRoutes({
      get() {},
      post(route: string, ...handlers: any[]) { if (route === '/api/settings') handler = handlers.at(-1); },
    } as any);
    const json = mock(() => {});
    const status = mock(() => ({ json }));
    handler({ body: { [key]: replacement, MEMINDEX_LOG_LEVEL: 'DEBUG' }, headers: {}, path: '/api/settings' }, { json, status });
    const persisted = JSON.parse(readFileSync(settingsPath, 'utf8'));
    expect(persisted[key]).toBe(original);
    expect(persisted.MEMINDEX_LOG_LEVEL).toBe('DEBUG');
    expect(json).toHaveBeenCalledWith({ success: true, message: 'Settings updated successfully' });
  });
}
