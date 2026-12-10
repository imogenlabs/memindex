import { expect, spyOn, test } from 'bun:test';
import * as settings from '../../../src/shared/hook-settings.js';
import * as runtime from '../../../src/services/hooks/runtime-selector.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';

test('server observation capture honors the same shell exclusion as local capture', async () => {
  let recorded = 0;
  const settingSpy = spyOn(settings, 'loadFromFileOnce').mockReturnValue({
    ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_SKIP_BASH_PATTERNS: '^pwd$',
  });
  const runtimeSpy = spyOn(runtime, 'resolveRuntimeContext').mockReturnValue({ runtime: 'server', projectId: 'fixture',
    serverBaseUrl: 'http://127.0.0.1:0', client: { recordEvent: async () => { recorded++; } } } as any);
  try {
    const input = { sessionId: 'server-shell-session', cwd: '/fixture/project', platform: 'claude',
      toolName: 'Bash', toolInput: { command: 'pwd' }, toolResponse: { stdout: '/fixture/project' } };
    await observationHandler.execute(input);
    expect(recorded).toBe(0);
  } finally { runtimeSpy.mockRestore(); settingSpy.mockRestore(); }
});
