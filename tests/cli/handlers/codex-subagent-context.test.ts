import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { codexAdapter } from '../../../src/cli/adapters/codex.js';
import { contextHandler } from '../../../src/cli/handlers/context.js';
import { getEventHandler } from '../../../src/cli/handlers/index.js';

// Keep fixtures in the authorized worktree; no live Codex rollouts are opened.
const fixtures = join(process.cwd(), '.scratch', 'codex-subagent', 'rollouts');
mkdirSync(fixtures, { recursive: true });
const parent = 'parent-thread';
const child = 'fresh-child-thread';

function rollout(name: string, payload: Record<string, unknown> = {}): string {
  const file = join(fixtures, name + '.jsonl');
  writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: {
    id: child,
    source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } },
    base_instructions: { text: 'x'.repeat(30_000) },
    ...payload,
  } }) + '\n' + 'not part of session metadata\n');
  return file;
}

async function start(transcriptPath?: string) {
  const input = codexAdapter.normalizeInput({
    session_id: parent, agent_id: child, agent_type: 'worker',
    cwd: process.cwd(), hook_event_name: 'SubagentStart', transcript_path: transcriptPath,
  });
  return codexAdapter.formatOutput(await getEventHandler('subagent-context').execute({ ...input, platform: 'codex' }));
}

describe('Codex subagent startup memory', () => {
  let render: ReturnType<typeof spyOn>;
  beforeEach(() => {
    // Timeline fetching has its own worker/server tests; exercise routing,
    // rollout detection and the host output contract here without a live worker.
    render = spyOn(contextHandler, 'execute').mockResolvedValue({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Project memory timeline' },
    });
  });
  afterEach(() => render.mockRestore());

  it('delivers memory to a fresh child even though its source names a parent', async () => {
    expect(await start(rollout('fresh'))).toEqual({
      hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'Project memory timeline' },
    });
    expect(render.mock.calls[0][0]).toMatchObject({ sessionId: parent, agentId: child, platform: 'codex' });
  });

  it('does not duplicate memory inherited by a fork', async () => {
    expect(await start(rollout('fork', { forked_from_id: parent }))).toEqual({ continue: true });
    expect(render).not.toHaveBeenCalled();
  });

  for (const forked_from_id of [null, '', 12]) {
    it(`treats an invalid fork id (${JSON.stringify(forked_from_id)}) as fresh history`, async () => {
      expect(await start(rollout('invalid-fork', { forked_from_id }))).toHaveProperty(
        'hookSpecificOutput.additionalContext', 'Project memory timeline',
      );
    });
  }

  it('still delivers memory when the rollout is missing, unreadable or malformed', async () => {
    const bad = join(fixtures, 'malformed.jsonl');
    writeFileSync(bad, '{not JSON}\n');
    for (const file of [undefined, join(fixtures, 'absent.jsonl'), fixtures, bad]) {
      expect(await start(file)).toHaveProperty('hookSpecificOutput.additionalContext', 'Project memory timeline');
    }
  });

  it('does not mistake a non-metadata record for proof of inherited history', async () => {
    const file = join(fixtures, 'wrong-record.jsonl');
    writeFileSync(file, JSON.stringify({ type: 'response_item', payload: { forked_from_id: parent } }));
    expect(await start(file)).toHaveProperty('hookSpecificOutput.additionalContext', 'Project memory timeline');
  });

  it('bounds rollout reads and falls back to memory for oversized metadata', async () => {
    const file = rollout('oversized', { padding: 'x'.repeat(1024 * 1024), forked_from_id: parent });
    expect(await start(file)).toHaveProperty('hookSpecificOutput.additionalContext', 'Project memory timeline');
  });

  it('preserves an outage notice without sending an empty context message', async () => {
    render.mockResolvedValue({
      exitCode: 0,
      systemMessage: 'Memory service unavailable',
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '' },
    });
    expect(await start()).toEqual({ systemMessage: 'Memory service unavailable' });
  });

  it('formats SubagentStart context using only fields the host accepts', () => {
    expect(codexAdapter.formatOutput({
      exitCode: 0, suppressOutput: true,
      hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'timeline' },
    })).toEqual({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'timeline' } });
  });

  it('registers startup memory for every Codex subagent type on POSIX and Windows', () => {
    const manifest = JSON.parse(readFileSync('plugin/hooks/codex-hooks.json', 'utf8'));
    const entries = manifest.hooks.SubagentStart;
    expect(entries).toHaveLength(1);
    expect(entries[0].matcher).toBeUndefined();
    expect(entries[0].hooks).toHaveLength(1);
    expect(entries[0].hooks[0].command).toContain('hook codex subagent-context');
    expect(entries[0].hooks[0].commandWindows).toContain("['hook','codex','subagent-context']");
    expect(entries[0].hooks[0].timeout).toBe(20);
  });
});
