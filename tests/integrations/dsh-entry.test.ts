import { describe, expect, it } from 'bun:test';
import { apply } from '../../src/integrations/dsh-plugin/index.js';

function host() {
  const tools: any[] = [];
  const listeners = new Map<string, (...args: any[]) => unknown>();
  return {
    tools, listeners,
    context: {
      tools: { register(tool: any) { tools.push(tool); } },
      skills: { register() {} },
      on(event: string, handler: (...args: any[]) => unknown) { listeners.set(event, handler); },
    },
  };
}

describe('DSH plugin configuration', () => {
  it('mounts with partial config without requiring the host to expand defaults', () => {
    const h = host();
    apply(h.context, { baseUrl: 'http://worker.invalid', injectContext: false });
    expect(h.tools.map(t => t.name)).toEqual(['mem_search', 'mem_timeline', 'mem_get_observations', 'mem_save', 'mem_context']);
    expect([...h.listeners.keys()]).toEqual(['agent/created']);
  });

  it.each([0, -1, 1.5, NaN])('rejects an invalid timeout %p before registration', timeoutMs => {
    const h = host();
    expect(() => apply(h.context, { timeoutMs })).toThrow('timeoutMs');
    expect(h.tools).toHaveLength(0);
  });
});
