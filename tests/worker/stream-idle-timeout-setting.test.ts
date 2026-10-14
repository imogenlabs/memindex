import { describe, expect, it } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import {
  DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS,
  resolveStreamIdleTimeoutMs,
} from '../../src/services/worker/streamed-chat-completion.js';
import { MAX_LLM_TIMEOUT_MS } from '../../src/services/worker/retry.js';

// #4737: a self-hosted backend that queues requests sends nothing while it
// waits, so the fixed 90s silence limit gave up on requests that were fine.
describe('MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS', () => {
  it('ships at the old 90s limit', () => {
    const shipped = SettingsDefaultsManager.getAllDefaults().MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS;
    expect(resolveStreamIdleTimeoutMs(shipped)).toBe(DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS);
  });

  it('uses a longer allowance when the operator sets one', () => {
    expect(resolveStreamIdleTimeoutMs('240000')).toBe(240_000);
    expect(resolveStreamIdleTimeoutMs(String(MAX_LLM_TIMEOUT_MS))).toBe(MAX_LLM_TIMEOUT_MS);
  });

  it('keeps the default for a value that cannot be used', () => {
    for (const raw of [undefined, '', 'abc', '0', '-5', '999', '12.5', String(MAX_LLM_TIMEOUT_MS + 1)]) {
      expect(resolveStreamIdleTimeoutMs(raw)).toBe(DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS);
    }
  });
});
