// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, spyOn } from 'bun:test';
import { createPromptInitFixture } from '../../../utils/prompt-init-fixture.js';

describe('delayed private init ingestion', () => {
  for (const timed of [true, false]) {
    it(`keeps a ${timed ? 'timed' : 'live untimed'} public observation after an older private init`, async () => {
      const fixture = await createPromptInitFixture(`delayed-private-${timed}`);
      const at = 1_700_000_000_000;
      const clock = spyOn(Date, 'now').mockReturnValue(at + 300);
      try {
        await fixture.init({ prompt: 'first public', eventOccurredAtEpochMs: at + 50 });
        const second = await fixture.init({ prompt: 'second public', eventOccurredAtEpochMs: at + 200 });
        expect(second.promptNumber).toBe(2);
        const priv = await fixture.init({ prompt: '<private>hidden</private>', eventOccurredAtEpochMs: at + 100 });
        expect(priv).toMatchObject({ reason: 'private', promptNumber: 3 });
        expect(await fixture.observe(`public-${timed}`, timed ? at + 300 : undefined))
          .toEqual({ ok: true, sessionDbId: second.sessionDbId });
        expect(fixture.store.db.query('SELECT prompt_number FROM tool_uses').all()).toEqual([{ prompt_number: 2 }]);
        expect(await fixture.summarize(at + 300)).toMatchObject({ status: 'accepted' });
        expect(await fixture.observe('historical-private', at + 150))
          .toMatchObject({ status: 'skipped', reason: 'private' });
        expect(await fixture.summarize(at + 150)).toMatchObject({ status: 'skipped', reason: 'private' });
        await fixture.init({ prompt: '<private>newest private</private>', eventOccurredAtEpochMs: at + 400 });
        if (!timed) {
          // An untimed observation must still suppress if the source clock is ahead.
          expect(await fixture.observe('newest-private-ahead'))
            .toMatchObject({ status: 'skipped', reason: 'private' });
        }
        clock.mockReturnValue(at + 500);
        expect(await fixture.observe('newest-private', timed ? at + 500 : undefined))
          .toMatchObject({ status: 'skipped', reason: 'private' });
        expect(await fixture.summarize(at + 500)).toMatchObject({ status: 'skipped', reason: 'private' });
      } finally { clock.mockRestore(); await fixture.close(); }
    });
  }
});
