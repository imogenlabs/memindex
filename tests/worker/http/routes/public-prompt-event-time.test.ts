// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, spyOn } from 'bun:test';
import { createPromptInitFixture } from '../../../utils/prompt-init-fixture.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';

const at = 1_700_000_000_000;

describe('public prompt event times', () => {
  for (const native of [false, true]) {
    it(`stores the init event time on the ${native ? 'native' : 'legacy'} path`, async () => {
      const fixture = await createPromptInitFixture(`event-time-${native}`);
      const clock = spyOn(Date, 'now').mockReturnValue(at + 100);
      try {
        await fixture.init({ prompt: 'public ask', eventOccurredAtEpochMs: at,
          ...(native ? { nativePromptId: 'turn-one' } : {}) });
        expect(fixture.store.db.query('SELECT created_at_epoch, created_at FROM user_prompts').get())
          .toEqual({ created_at_epoch: at, created_at: '2023-11-14T22:13:20.000Z' });
      } finally { clock.mockRestore(); await fixture.close(); }
    });
  }

  for (const processingDelay of [100, 20_100]) {
    it(`records the public re-ask across a private event when replay is ${processingDelay}ms late`, async () => {
      const fixture = await createPromptInitFixture(`spooled-reask-${processingDelay}`);
      const clock = spyOn(Date, 'now').mockReturnValue(at + processingDelay);
      try {
        await fixture.init({ prompt: 'repeat me', eventOccurredAtEpochMs: at });
        await fixture.init({ prompt: '<private>hidden</private>', eventOccurredAtEpochMs: at + 10 });
        expect(await fixture.init({ prompt: 'repeat me', eventOccurredAtEpochMs: at + 20 }))
          .toMatchObject({ skipped: false, promptNumber: 3 });
        clock.mockReturnValue(at + processingDelay + 20_000);
        expect(await fixture.init({ prompt: 'repeat me', eventOccurredAtEpochMs: at + 20 }))
          .toMatchObject({ skipped: true, reason: 'duplicate', promptNumber: 3 });
        expect(fixture.store.db.query('SELECT prompt_number, created_at_epoch FROM user_prompts ORDER BY prompt_number').all())
          .toEqual([{ prompt_number: 1, created_at_epoch: at }, { prompt_number: 3, created_at_epoch: at + 20 }]);
      } finally { clock.mockRestore(); await fixture.close(); }
    });
  }

  it('uses the processing clock for absent or invalid event times on both save paths', () => {
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const id = store.createSDKSession('fallback-times', 'fixture', '');
      for (const time of [undefined, null, 0, -1, NaN, Infinity, 1.5, Number.MAX_VALUE]) {
        store.saveUserPrompt('fallback-times', 1, 'legacy', id, undefined, undefined, time as any);
        store.saveNativeUserPrompt('fallback-times', id, `native-${String(time)}`, 'native', 'native', time as any);
      }
      expect(store.db.query('SELECT DISTINCT created_at_epoch FROM user_prompts').all())
        .toEqual([{ created_at_epoch: at }]);
    } finally { clock.mockRestore(); store.close(); }
  });
});
