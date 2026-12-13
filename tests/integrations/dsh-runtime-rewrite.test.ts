import { describe, expect, it } from 'bun:test';
import { applyMemoryTools } from '../../src/integrations/dsh-plugin/tools.js';
import { applyMemoryHooks } from '../../src/integrations/dsh-plugin/hooks.js';
import type { Context } from '../../src/integrations/dsh-plugin/sdk-contract.js';
import type { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js';

function host() {
  const tools = new Map<string, any>();
  const events = new Map<string, (...args: any[]) => unknown>();
  const ctx: Context = {
    on(event, callback) { events.set(event, callback); },
    tools: { register(tool: any) { tools.set(tool.name, tool); } },
    skills: { register() {} },
  };
  return { ctx, tools, events };
}

const agent = { session: { id: 'session-a', header: { cwd: '/work/app' } }, inject() {} };

describe('independent DSH runtime contract', () => {
  it('summarizes an existing session without initializing a synthetic user prompt', async () => {
    const { ctx, events } = host();
    const calls: unknown[] = [];
    applyMemoryHooks(ctx, {
      sessionInit: async (input: unknown) => { calls.push(['init', input]); },
      sessionSummarize: async (input: unknown) => { calls.push(['summary', input]); },
    } as WorkerClient, {
      injectContext: false, ingest: false, summarize: true,
      toolFilter: { names: [] }, platformSource: 'dsh',
    });
    await events.get('agent/created')!({ agent });
    await events.get('agent/turn-stopping')!({ agent });
    const expected = { contentSessionId: 'session-a', project: 'app', platformSource: 'dsh' };
    expect(calls).toEqual([['summary', expected]]);
  });

  it('captures final tool results with error metadata without participating in result policy', async () => {
    const { ctx, events } = host();
    const saved: unknown[] = [];
    applyMemoryHooks(ctx, { save: async (input: unknown) => { saved.push(input); } } as WorkerClient, {
      injectContext: false, ingest: true, summarize: false,
      toolFilter: { names: ['read'] }, platformSource: 'dsh',
    });
    expect(events.has('tools/post-execute')).toBe(false);
    const capture = events.get('tools/result');
    expect(capture).toBeDefined();
    await capture!({ name: 'read', agent }, { content: [{ type: 'text', text: ' final content ' }] });
    await capture!({ name: 'read', agent }, { isError: true, content: [{ type: 'text', text: 'blocked' }] });
    await capture!({ name: 'bash', agent }, { content: [{ type: 'text', text: 'unselected' }] });
    await capture!({ name: 'read' }, { content: [{ type: 'text', text: 'no owner' }] });
    expect(saved).toEqual([
      { text: '[read] final content', cwd: '/work/app', metadata: { platformSource: 'dsh' } },
      { text: '[read] blocked', cwd: '/work/app', metadata: { platformSource: 'dsh', is_error: true } },
    ]);
  });

  it('declares timestamps present in timeline canonical values', async () => {
    const { ctx, tools } = host();
    applyMemoryTools(ctx, { timeline: async () => ({ items: [{ id: 7, title: 'Decision', createdAtEpoch: 1234 }] }) } as WorkerClient, { timeoutMs: 500 });
    const timeline = tools.get('mem_timeline');
    expect(timeline.output.schema.properties.items.items.properties.createdAtEpoch).toBeDefined();
    expect(await timeline.execute({ anchor: 7 }, {})).toEqual({ items: [{ id: 7, title: 'Decision', createdAtEpoch: 1234 }] });
  });

  it('forwards query filters and cancellation while retaining full worker detail fields', async () => {
    const { ctx, tools } = host();
    const signal = new AbortController().signal;
    const calls: unknown[] = [];
    const observation = { id: 9, title: 'Session', syncedAt: 88, agentId: 'agent-3', facts: ['fact'], metadata: { source: 'manual' } };
    applyMemoryTools(ctx, {
      search: async (...args: unknown[]) => { calls.push(args); return { items: [] }; },
      getObservations: async () => ({ items: [observation] }),
    } as unknown as WorkerClient, { timeoutMs: 500 });
    await tools.get('mem_search').execute({ query: ' question ', obsType: 'decision', orderBy: 'date_asc', limit: 4, offset: 2 }, { signal });
    expect(calls).toEqual([[{ query: 'question', obsType: 'decision', orderBy: 'date_asc', limit: 4, offset: 2 }, signal]]);
    const detail = tools.get('mem_get_observations');
    const value = await detail.execute({ ids: [9] }, { signal });
    expect(value).toEqual({ items: [observation] });
    const rendered = detail.output.render({}, value)[0].text;
    expect(rendered).toContain('syncedAt: 88');
    expect(rendered).toContain('agentId: agent-3');
  });
});
