import { describe, expect, it, mock } from 'bun:test';
import { ServerClientError } from '../../src/services/hooks/server-client.js';
import { ImportSourceError, type ImportPayload } from '../../src/services/import/import-payload.js';
import { importPayloadToServer } from '../../src/services/import/server-import.js';

function payload(): ImportPayload {
  return {
    sessions: [],
    prompts: [{ content_session_id: 'c1', prompt_number: 1, prompt_text: 'fix the login bug', created_at_epoch: 10 }],
    observations: [
      { memory_session_id: 'm1', project: 'p', type: 'bugfix', title: 'Login fixed', narrative: 'Changed the cookie path.', facts: '["cookie path is /"]', created_at_epoch: 20 },
      { memory_session_id: 'm1', project: 'p', type: 'discovery', title: '', narrative: '', text: '', facts: null, created_at_epoch: 21 },
    ],
    summaries: [{ memory_session_id: 'm1', project: 'p', request: 'Fix login', learned: 'Cookies matter', created_at_epoch: 30 }],
  };
}

function fakeClient(behaviour: (call: number, input: any) => Promise<{ existing?: boolean }>) {
  const add = mock(async (input: any) => {
    const calls = add.mock.calls.length;
    const reply = await behaviour(calls, input);
    return { ...reply, memory: { id: `id-${calls}`, projectId: input.projectId } };
  });
  return { client: { addObservation: add } as any, add };
}

describe('importPayloadToServer', () => {
  it('counts what it would send on a dry run and sends nothing', async () => {
    const { client, add } = fakeClient(async () => ({}));
    const result = await importPayloadToServer(payload(), client, 'proj', { dryRun: true });
    expect(add).not.toHaveBeenCalled();
    expect(result.observations).toEqual({ found: 2, imported: 1, alreadyPresent: 0, rejected: 1 });
    expect(result.summaries.imported).toBe(1);
    expect(result.prompts.imported).toBe(1);
    expect(result.rejectedExamples[0].reason).toContain('no text');
  });

  it('sends every note with a stable key that does not start with "generation:"', async () => {
    const first = fakeClient(async () => ({}));
    await importPayloadToServer(payload(), first.client, 'proj');
    const second = fakeClient(async () => ({}));
    await importPayloadToServer(payload(), second.client, 'proj');
    const keys = (add: typeof first.add) => add.mock.calls.map(call => (call[0] as any).generationKey).sort();
    expect(first.add).toHaveBeenCalledTimes(3);
    expect(keys(first.add)).toEqual(keys(second.add));
    for (const key of keys(first.add)) {
      expect(key.startsWith('generation:')).toBe(false);
      expect(key.length).toBeLessThanOrEqual(200);
    }
    const bugfix = first.add.mock.calls.map(call => call[0] as any).find(input => input.kind === 'bugfix');
    expect(bugfix.projectId).toBe('proj');
    expect(bugfix.content).toContain('Login fixed');
    expect(bugfix.content).toContain('cookie path is /');
    expect(bugfix.createdAtEpoch).toBe(20);
  });

  it('counts notes the server already has, so a second run adds nothing twice', async () => {
    const { client } = fakeClient(async () => ({ existing: true }));
    const result = await importPayloadToServer(payload(), client, 'proj');
    expect(result.observations.alreadyPresent).toBe(1);
    expect(result.observations.imported).toBe(0);
    expect(result.summaries.alreadyPresent).toBe(1);
    expect(result.prompts.alreadyPresent).toBe(1);
  });

  it('retries a busy server and then succeeds', async () => {
    const { client, add } = fakeClient(async call => {
      if (call === 1) throw new ServerClientError('http_error', 'busy', { status: 503 });
      return {};
    });
    const result = await importPayloadToServer(payload(), client, 'proj', { concurrency: 1 });
    expect(add.mock.calls.length).toBe(4);
    expect(result.observations.imported + result.summaries.imported + result.prompts.imported).toBe(3);
  });

  it('stops and says so when the server refuses the key', async () => {
    const { client, add } = fakeClient(async () => {
      throw new ServerClientError('http_error', 'Invalid API key', { status: 403 });
    });
    const error = await importPayloadToServer(payload(), client, 'proj', { concurrency: 1 }).catch(caught => caught);
    expect(error).toBeInstanceOf(ImportSourceError);
    expect(error.message).toContain('refused the key');
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('records a note the server rejects and carries on with the rest', async () => {
    const { client } = fakeClient(async call => {
      if (call === 1) throw new ServerClientError('http_error', 'too long', { status: 400 });
      return {};
    });
    const result = await importPayloadToServer(payload(), client, 'proj', { concurrency: 1 });
    const rejected = result.observations.rejected + result.summaries.rejected + result.prompts.rejected;
    expect(rejected).toBe(2);
    expect(result.rejectedExamples.some(example => example.reason.includes('400'))).toBe(true);
  });
});
