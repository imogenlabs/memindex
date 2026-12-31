import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { settleHookSpoolNudges } from '../../../src/cli/spool-hook-event.js';
import { HookSpool } from '../../../src/shared/hook-spool.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';
import * as runtimeSelector from '../../../src/services/hooks/runtime-selector.js';

const BARE_SECRET = 'k3Jx9QpLm2VbN7tRzW4yHc8D';

describe('observationHandler hook spool credential-reader redaction', () => {
  let loadSpy: ReturnType<typeof spyOn>;
  let runtimeSpy: ReturnType<typeof spyOn>;

  function useSettings(overrides: Record<string, string>): void {
    loadSpy?.mockRestore();
    loadSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      ...overrides,
    }));
    _resetRedactionConfigCache();
  }

  beforeEach(() => {
    runtimeSpy = spyOn(runtimeSelector, 'resolveRuntimeContext').mockReturnValue({
      runtime: 'worker',
    } as never);
    useSettings({});
  });

  afterEach(async () => {
    await settleHookSpoolNudges();
    runtimeSpy.mockRestore();
    loadSpy.mockRestore();
    _resetRedactionConfigCache();
  });

  it('replaces credential-reader toolResponse with marker before writing the hook spool file', async () => {
    await observationHandler.execute({
      sessionId: 'spool-cred-session',
      cwd: '/tmp/spool-cred-project',
      platform: 'claude-code',
      toolName: 'Bash',
      toolInput: { command: 'gh auth token' },
      toolResponse: { stdout: BARE_SECRET },
      toolUseId: 'toolu_cred_1',
    });

    const spool = new HookSpool();
    const entry = spool.entries().find((e) => e.kind === 'observation' && e.payload.toolUseId === 'toolu_cred_1');
    expect(entry).toBeDefined();
    expect(JSON.stringify(entry!.payload)).not.toContain(BARE_SECRET);
    expect(entry!.payload.toolResponse).toBe("<redacted type='credential_reader_output'/>");
  });

  it('preserves credential-reader toolResponse in the spool file when redaction is disabled', async () => {
    useSettings({ MEMINDEX_REDACT_ENABLED: 'false' });

    await observationHandler.execute({
      sessionId: 'spool-cred-session',
      cwd: '/tmp/spool-cred-project',
      platform: 'claude-code',
      toolName: 'Bash',
      toolInput: { command: 'gh auth token' },
      toolResponse: { stdout: BARE_SECRET },
      toolUseId: 'toolu_cred_2',
    });

    const spool = new HookSpool();
    const entry = spool.entries().find((e) => e.kind === 'observation' && e.payload.toolUseId === 'toolu_cred_2');
    expect(entry).toBeDefined();
    expect(JSON.stringify(entry!.payload)).toContain(BARE_SECRET);
  });
});
