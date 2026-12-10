// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test';
import { createPromptInitFixture } from '../../../utils/prompt-init-fixture.js';

test('a restored public number cannot expose a private boundary or suppress the later public turn', async () => {
  const fixture = await createPromptInitFixture('restored-boundary');
  try {
    const { sessionDbId } = await fixture.init({ prompt: 'public one', eventOccurredAtEpochMs: 50 });
    await fixture.init({ prompt: '<private>private two</private>', eventOccurredAtEpochMs: 100 });
    expect(fixture.store.importUserPrompt({ content_session_id: 'restored-boundary',
      platform_source: 'hermes', session_db_id: sessionDbId, prompt_number: 2,
      prompt_text: 'restored public two', created_at: new Date(200).toISOString(), created_at_epoch: 200,
    }).imported).toBe(true);

    expect(await fixture.observe('private-tool', 150)).toMatchObject({ status: 'skipped', reason: 'private' });
    expect(fixture.store.db.query('SELECT COUNT(*) AS n FROM tool_uses').get()).toEqual({ n: 0 });
    expect(fixture.store.db.query('SELECT COUNT(*) AS n FROM pending_messages').get()).toEqual({ n: 0 });
    expect(await fixture.summarize(150)).toMatchObject({ status: 'skipped', reason: 'private' });
    expect(await fixture.observe('public-tool', 250)).toEqual({ ok: true, sessionDbId });
    expect(await fixture.summarize(250)).toEqual({ status: 'accepted' });
    expect(fixture.store.db.query('SELECT tool_use_id FROM tool_uses').all()).toEqual([{ tool_use_id: 'public-tool' }]);
    expect(await fixture.observe('untimed-public-tool')).toEqual({ ok: true, sessionDbId });
  } finally { await fixture.close(); }
});
