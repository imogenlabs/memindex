import { describe, expect, it } from 'bun:test';
import { join } from 'path';
import { readTranscriptConversation } from '../../src/services/endless/transcript-turns.js';
import {
  GENERATED_SUMMARY_HEADING,
  PRIVATE_MESSAGE,
  PRIVATE_REPLY,
  RECONSTRUCTED_MODE_LINE,
  TRUNCATION_MARKER,
  renderBottle,
  type BottleSources,
} from '../../src/services/endless/BottleRenderer.js';
import { MAX_STORED_PROMPT_CHARS } from '../../src/services/sqlite/prompt-storage.js';
import {
  SESSION_ID,
  assistantText,
  makeTempDir,
  midTurnCompactedSession,
  userPrompt,
  writeTranscript,
} from './transcript-fixture.js';

const T0 = Date.parse('2026-10-17T09:00:00.000Z');

function sources(overrides: Partial<BottleSources> = {}): BottleSources {
  return {
    contentSessionId: SESSION_ID,
    project: 'app',
    cwd: '/work/app',
    startedAtEpoch: T0,
    transcript: null,
    prompts: [],
    observations: [],
    summaries: [],
    renderedAtEpoch: T0 + 3_600_000,
    ...overrides,
  };
}

const observation = (id: number, promptNumber: number | null, title: string, narrative: string, minutes: number) => ({
  id, promptNumber, type: 'change', title, subtitle: null, narrative, createdAtEpoch: T0 + minutes * 60_000,
});

describe('Endless Mode bottle: compact mid-turn', () => {
  it('keeps the unfinished turn\'s assistant text word for word and leaves tool traffic out', async () => {
    const dir = makeTempDir('render-midturn');
    // The last line is half-written, as when Claude Code is still appending.
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), midTurnCompactedSession(), '{"type":"assistant","message":{"content":[{"type":"text","text":"TORN');
    const transcript = await readTranscriptConversation(path);

    expect(transcript.compacted).toBe(true);
    expect(transcript.cwd).toBe('/work/app');

    const bottle = renderBottle(sources({ transcript }))!;
    expect(bottle.mode).toBe('full');
    expect(bottle.markdown).toContain('mode: full');
    expect(bottle.markdown).toContain('Moving the tokenizer now — creating tokenizer.ts with the scan loop.');
    expect(bottle.markdown).toContain('## Original request\nRefactor the parser into two modules');
    expect(bottle.markdown).not.toContain('TOOL-OUTPUT-NEVER-RENDERED');
    expect(bottle.markdown).not.toContain('THINKING-NEVER-RENDERED');
    expect(bottle.markdown).not.toContain('COMPACT-SUMMARY-NEVER-RENDERED');
    expect(bottle.markdown).not.toContain('TORN');
    // The unfinished turn is the last thing in the record.
    const lastUser = bottle.markdown.lastIndexOf('Now move the tokenizer');
    const lastReply = bottle.markdown.lastIndexOf('Moving the tokenizer now');
    expect(lastUser).toBeGreaterThan(-1);
    expect(lastReply).toBeGreaterThan(lastUser);
    expect(bottle.currentTask).toBe('Good. Now move the tokenizer into tokenizer.ts');
  });

  it('files observations under the message they belong to, by prompt number', async () => {
    const dir = makeTempDir('render-placement');
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), midTurnCompactedSession());
    const transcript = await readTranscriptConversation(path);
    const bottle = renderBottle(sources({
      transcript,
      prompts: [
        { promptNumber: 1, text: 'Refactor the parser into two modules', createdAtEpoch: T0 },
        { promptNumber: 2, text: 'Good. Now move the tokenizer into tokenizer.ts', createdAtEpoch: T0 + 120_000 },
      ],
      observations: [
        observation(501, 1, 'Read parser.ts', 'Found two concerns. More detail follows.', 1),
        observation(502, 2, 'Created tokenizer.ts', 'Scan loop moved out of parser.ts.', 3),
      ],
    }))!;

    const md = bottle.markdown;
    expect(md).toContain('- [#501] Read parser.ts — Found two concerns');
    expect(md).not.toContain('More detail follows');
    expect(md.indexOf('[#501]')).toBeGreaterThan(md.indexOf('**User**'));
    expect(md.indexOf('[#501]')).toBeLessThan(md.indexOf('Now move the tokenizer'));
    expect(md.indexOf('[#502]')).toBeGreaterThan(md.lastIndexOf('Now move the tokenizer'));
    expect(md.indexOf('[#502]')).toBeLessThan(md.indexOf('Moving the tokenizer now'));
  });

  it('leaves out a branch the user rewound away from', async () => {
    const dir = makeTempDir('render-rewind');
    const line = (uuid: string, parentUuid: string | null, body: Record<string, unknown>) => ({ ...body, uuid, parentUuid });
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      line('p1', null, userPrompt('Add a login page')),
      line('a1', 'p1', assistantText('Added the login page.')),
      line('p2', 'a1', userPrompt('ABANDONED: switch everything to tabs')),
      line('a2', 'p2', assistantText('ABANDONED: switched to tabs.')),
      // /rewind to after a1, then a different request:
      line('p3', 'a1', userPrompt('Now add a logout button')),
      line('a3', 'p3', assistantText('Added the logout button.')),
    ]);
    const bottle = renderBottle(sources({
      transcript: await readTranscriptConversation(path),
      prompts: [
        { promptNumber: 1, text: 'Add a login page', createdAtEpoch: T0 },
        { promptNumber: 2, text: 'ABANDONED: switch everything to tabs', createdAtEpoch: T0 + 60_000 },
        { promptNumber: 3, text: 'Now add a logout button', createdAtEpoch: T0 + 120_000 },
      ],
      observations: [
        observation(31, 1, 'Login page added', 'Form and route.', 1),
        observation(32, 2, 'ABANDONED tabs everywhere', 'Converted indentation.', 2),
        observation(33, 3, 'Logout button added', 'Header button.', 3),
      ],
    }))!;
    expect(bottle.markdown).not.toContain('ABANDONED');
    expect(bottle.markdown).toContain('[#31]');
    expect(bottle.markdown).toContain('[#33]');
    expect(bottle.markdown).toContain('Added the login page.');
    expect(bottle.markdown).toContain('Added the logout button.');
  });

  it('keeps lines whose links are broken rather than lose them', async () => {
    const dir = makeTempDir('render-broken-links');
    const line = (uuid: string, parentUuid: string | null, body: Record<string, unknown>) => ({ ...body, uuid, parentUuid });
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      line('p1', 'missing-line', userPrompt('Earlier message kept')),
      line('a1', 'p1', assistantText('Earlier reply kept.')),
      line('p2', null, userPrompt('Later message')),
      line('a2', 'p2', assistantText('Later reply.')),
    ]);
    const md = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!.markdown;
    expect(md).toContain('Earlier reply kept.');
    expect(md).toContain('Later reply.');
  });

  it('keeps the conversation when a late progress line points back at an older message', async () => {
    const dir = makeTempDir('render-progress-tip');
    const line = (uuid: string, parentUuid: string | null, body: Record<string, unknown>) => ({ ...body, uuid, parentUuid });
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      line('p1', null, userPrompt('Run the build')),
      line('a1', 'p1', assistantText('Build started in the background.')),
      line('p2', 'a1', userPrompt('Meanwhile, fix the README')),
      line('a2', 'p2', assistantText('README fixed.')),
      line('g1', 'a1', { type: 'progress', data: { type: 'bash_progress' }, timestamp: '2026-10-17T11:00:00.000Z' }),
    ]);
    const md = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!.markdown;
    expect(md).toContain('Meanwhile, fix the README');
    expect(md).toContain('README fixed.');
  });

  it('keeps a text block written as a sibling line of a live message', async () => {
    const dir = makeTempDir('render-siblings');
    const line = (uuid: string, parentUuid: string | null, body: Record<string, unknown>) => ({ ...body, uuid, parentUuid });
    const text = assistantText('Checking the config first.');
    const toolOnly = { ...assistantText('x'), message: { ...(text.message as object), content: [{ type: 'tool_use', id: 'toolu_9', name: 'Read', input: {} }] } };
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      line('p1', null, userPrompt('Why does start fail?')),
      line('a1-text', 'p1', text),
      line('a1-tool', 'p1', toolOnly),
      line('r1', 'a1-tool', { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_9', content: 'ok' }] } }),
      line('a2', 'r1', assistantText('The port is taken.')),
    ]);
    const md = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!.markdown;
    expect(md).toContain('Checking the config first.');
    expect(md).toContain('The port is taken.');
  });

  it('counts a prompt typed while Claude was busy (queued) as the user\'s message', async () => {
    const dir = makeTempDir('render-queued');
    const queued = (prompt: string, origin = 'human') => ({
      type: 'attachment', uuid: `q-${prompt.length}`, timestamp: '2026-10-17T12:00:00.000Z',
      attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: origin } },
    });
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      userPrompt('Start the migration'),
      assistantText('Migrating.'),
      queued('Also back up the table first'),
      queued('<task-notification><task-id>x</task-id></task-notification>', 'task'),
      assistantText('Backing up the table before the next step.'),
    ]);
    const md = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!.markdown;
    expect(md).toContain('Also back up the table first');
    expect(md).not.toContain('task-notification');
    expect(md.indexOf('Also back up the table first')).toBeLessThan(md.indexOf('Backing up the table'));
  });

  it('is the same file every time for the same sources', async () => {
    const dir = makeTempDir('render-stable');
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), midTurnCompactedSession());
    const a = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!;
    const b = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!;
    expect(b.markdown).toBe(a.markdown);
  });
});

describe('Endless Mode bottle: privacy', () => {
  const SECRETS = ['SECRET-USER', 'SECRET-ASSISTANT', 'SECRET-REMINDER', 'SECRET-OBSERVATION', 'SECRET-SUMMARY', 'SECRET-PROMPT'];
  const expectNoSecrets = (markdown: string) => {
    for (const secret of SECRETS) expect(markdown).not.toContain(secret);
  };

  const privateObservations = [observation(7, 1, 'Checked <private>SECRET-OBSERVATION</private> config', 'Read it. <private>SECRET-OBSERVATION</private>', 1)];
  const privateSummaries = [{
    promptNumber: 1, request: 'Ship it <private>SECRET-SUMMARY</private>', investigated: null, learned: null,
    completed: 'done', nextSteps: null, notes: null, createdAtEpoch: T0 + 120_000,
  }];

  it('strips private content from user and assistant messages in a full render', async () => {
    const dir = makeTempDir('render-private-full');
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      userPrompt('Deploy with key <private>SECRET-USER</private> please <system-reminder>SECRET-REMINDER</system-reminder>'),
      assistantText('Deploying now. <private>SECRET-ASSISTANT</private> All set.'),
    ]);
    const bottle = renderBottle(sources({
      transcript: await readTranscriptConversation(path),
      observations: privateObservations,
      summaries: privateSummaries,
    }))!;
    expect(bottle.markdown).toContain('Deploy with key  please');
    expect(bottle.markdown).toContain('Deploying now.  All set.');
    expectNoSecrets(bottle.markdown);
    expectNoSecrets(bottle.currentTask ?? '');
  });

  it('leaves out the reply to a wholly private message, which may repeat it untagged', async () => {
    const dir = makeTempDir('render-private-turn');
    const path = writeTranscript(join(dir, `${SESSION_ID}.jsonl`), [
      userPrompt('Start the release'),
      assistantText('Starting.'),
      userPrompt('<private>the vault code is SECRET-USER</private>'),
      assistantText('Noted: the vault code is SECRET-ASSISTANT.'),
      userPrompt('Carry on'),
      assistantText('Carrying on with the release.'),
    ]);
    const bottle = renderBottle(sources({ transcript: await readTranscriptConversation(path) }))!;
    expectNoSecrets(bottle.markdown);
    expect(bottle.markdown).toContain(PRIVATE_MESSAGE);
    expect(bottle.markdown).toContain(PRIVATE_REPLY);
    expect(bottle.markdown).toContain('Carrying on with the release.');
    expect(bottle.currentTask).toBe('Carry on');
  });

  it('strips private content in a reconstructed render too', () => {
    const bottle = renderBottle(sources({
      prompts: [{ promptNumber: 1, text: 'Use <private>SECRET-PROMPT</private> here', createdAtEpoch: T0 }],
      observations: privateObservations,
      summaries: privateSummaries,
    }))!;
    expect(bottle.mode).toBe('reconstructed');
    expectNoSecrets(bottle.markdown);
    expectNoSecrets(bottle.currentTask ?? '');
  });
});

describe('Endless Mode bottle: reconstructed (transcript gone)', () => {
  const truncated = `${'A'.repeat(MAX_STORED_PROMPT_CHARS - 1)}…`;
  const rendered = () => renderBottle(sources({
    prompts: [
      { promptNumber: 2, text: 'Second: add the cache', createdAtEpoch: T0 + 10 * 60_000 },
      { promptNumber: 1, text: 'First: build the importer', createdAtEpoch: T0 },
      { promptNumber: 3, text: truncated, createdAtEpoch: T0 + 20 * 60_000 },
    ],
    observations: [
      observation(12, 2, 'Added cache layer', 'Cache sits in front of the store.', 12),
      observation(11, 1, 'Built importer', 'Importer reads JSONL.', 2),
      observation(10, null, 'Earlier setup', 'Before anything was typed.', -5),
      observation(13, 99, 'Late fix', 'Filed under a prompt with no row.', 25),
    ],
    summaries: [{
      promptNumber: 2,
      request: 'Add a cache',
      investigated: null,
      learned: 'The store is slow on cold start.\nA cache fixes it.',
      completed: 'Cache added',
      nextSteps: 'Measure the hit rate',
      notes: null,
      createdAtEpoch: T0 + 15 * 60_000,
    }],
  }))!;

  it('declares the mode and never writes an assistant message', () => {
    const bottle = rendered();
    expect(bottle.mode).toBe('reconstructed');
    expect(bottle.markdown).toContain(RECONSTRUCTED_MODE_LINE);
    expect(bottle.markdown).not.toContain('**Assistant**');
    expect(bottle.markdown).not.toContain('mode: full');
  });

  it('puts summaries only in quoted blocks marked as generated', () => {
    const md = rendered().markdown;
    expect(md).toContain(GENERATED_SUMMARY_HEADING);
    for (const fragment of ['Add a cache', 'The store is slow on cold start.', 'A cache fixes it.', 'Cache added', 'Measure the hit rate']) {
      const lines = md.split('\n').filter(line => line.includes(fragment));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line.startsWith('>')).toBe(true);
    }
  });

  it('orders everything by prompt number and places loose observations by time', () => {
    const md = rendered().markdown;
    // The first prompt also opens the file as the original request; compare the message itself.
    const at = (text: string) => md.lastIndexOf(text);
    expect(at('[#10]')).toBeLessThan(at('First: build the importer'));
    expect(at('First: build the importer')).toBeLessThan(at('[#11]'));
    expect(at('[#11]')).toBeLessThan(at('Second: add the cache'));
    expect(at('Second: add the cache')).toBeLessThan(at('[#12]'));
    expect(at('[#12]')).toBeLessThan(at(GENERATED_SUMMARY_HEADING));
    expect(at(GENERATED_SUMMARY_HEADING)).toBeLessThan(at(truncated));
    expect(at(truncated)).toBeLessThan(at('[#13]'));
  });

  it('marks a prompt that was cut at the storage limit', () => {
    const md = rendered().markdown;
    expect(md).toContain(`${truncated}\n${TRUNCATION_MARKER}`);
    expect(md.split(TRUNCATION_MARKER)).toHaveLength(2);
  });

  it('takes the current task from the last summary', () => {
    expect(rendered().currentTask).toBe('Measure the hit rate');
  });

  it('reports nothing to render when there is no transcript, prompt, observation or summary', () => {
    expect(renderBottle(sources())).toBeNull();
  });

  it('still renders a session that kept only its summaries', () => {
    const bottle = renderBottle(sources({
      summaries: [{
        promptNumber: null, request: 'Tidy the logs', investigated: null, learned: null,
        completed: null, nextSteps: 'Rotate weekly', notes: null, createdAtEpoch: T0,
      }],
    }))!;
    expect(bottle.mode).toBe('reconstructed');
    expect(bottle.markdown).toContain('> **Next steps:** Rotate weekly');
    expect(bottle.currentTask).toBe('Rotate weekly');
  });
});
