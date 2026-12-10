import { expect, spyOn, test } from 'bun:test';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

test('replayed documents are reconciled before add and unchanged text is not re-embedded', async () => {
  const stored = new Map([['old', 'existing text']]);
  const additions: string[][] = [];
  const updates: any[] = [];
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({ callTool: async (tool: string, args: any) => {
    if (tool === 'chroma_create_collection') return {};
    if (tool === 'chroma_get_documents') {
      const ids = args.ids.filter((id: string) => stored.has(id));
      return { ids, documents: ids.map((id: string) => stored.get(id)) };
    }
    if (tool === 'chroma_add_documents') {
      additions.push(args.ids);
      if (args.ids.some((id: string) => stored.has(id))) throw new Error('IDs already exist');
      args.ids.forEach((id: string, i: number) => stored.set(id, args.documents[i])); return {};
    }
    if (tool === 'chroma_update_documents') { updates.push(args); return {}; }
    throw new Error(`Unexpected fixture operation ${tool}`);
  } } as any);
  try {
    const sync = new ChromaSync('preflight');
    expect(await sync.addDocuments([{ id: 'old', document: 'existing text', metadata: { sqlite_id: 1 } },
      { id: 'new', document: 'new text', metadata: { sqlite_id: 2 } }])).toBe(2);
    expect(additions).toEqual([['new']]);
    expect(stored.get('new')).toBe('new text');
    expect(updates[0].documents).toBeUndefined();
  } finally { transport.mockRestore(); }
});
