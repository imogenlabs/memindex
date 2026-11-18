import { describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { antigravityCliAdapter } from '../../src/cli/adapters/antigravity-cli.js';

describe('PostInvocation observations', () => {
  const oldTurn = [
    { type: 'USER_INPUT', content: 'old turn' },
    { type: 'PLANNER_RESPONSE', content: 'Old answer.' },
  ];
  for (const [name, nodes, response] of [
    ['tool-only step', [...oldTurn, { type: 'USER_INPUT', content: 'fix the bug' }, { type: 'PLANNER_RESPONSE' }, { type: 'TOOL_RESULT' }], undefined],
    ['no response yet', [...oldTurn, { type: 'USER_INPUT', content: 'fix the bug' }], undefined],
    ['text reply', [{ type: 'USER_INPUT', content: 'fix the bug' }, { type: 'PLANNER_RESPONSE' }, { type: 'TOOL_RESULT' }, { type: 'PLANNER_RESPONSE', content: 'I fixed it.' }], 'I fixed it.'],
  ] as const) {
    it(`captures only this invocation's response: ${name}`, () => {
      const directory = mkdtempSync(join(tmpdir(), 'antigravity-turn-'));
      try {
        const transcriptPath = join(directory, 'transcript.jsonl');
        writeFileSync(transcriptPath, nodes.map(node => JSON.stringify(node)).join('\n') + '\n');
        const normalized = antigravityCliAdapter.normalizeInput({
          workspacePaths: [directory], conversationId: 'conv-1', transcriptPath, invocationNum: 2, initialNumSteps: 0,
        });
        expect(normalized.toolName).toBe(response ? 'AntigravityProvider' : undefined);
        expect(normalized.toolResponse).toEqual(response ? { response } : undefined);
        if (response) expect(normalized.toolInput).toEqual({ prompt: 'fix the bug' });
      } finally { removeTree(directory, tmpdir()); }
    });
  }
});
