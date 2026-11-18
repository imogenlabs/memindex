import { describe, expect, it } from 'bun:test';
import { applyMemoryHooks } from '../../src/integrations/dsh-plugin/hooks.js';
import type { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js';

describe('DSH memory hook source', () => {
  for (const platformSource of ['dsh', undefined]) it(`preserves configured source ${platformSource}`, async () => {
    const handlers = new Map<string, Function>();
    const posts: unknown[] = [];
    applyMemoryHooks({ on: (event: string, handler: Function) => handlers.set(event, handler) } as any,
      { save: async (body: unknown) => { posts.push(body); } } as WorkerClient,
      { platformSource, injectContext: false, ingest: true, summarize: false, toolFilter: { names: ['read'] } });
    const agent = { session: { id: 's1', header: { cwd: '/tmp/proj' } } };
    await handlers.get('tools/result')!({ name: 'read', agent }, { isError: false, content: [{ type: 'text', text: 'file body' }] });
    expect(posts).toEqual([{ text: '[read] file body', cwd: '/tmp/proj',
      ...(platformSource ? { metadata: { platformSource } } : {}),
    }]);
  });
});
