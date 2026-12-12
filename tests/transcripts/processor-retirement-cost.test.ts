import { expect, test } from 'bun:test';
import { TranscriptEventProcessor, type TranscriptFileContext } from '../../src/services/transcripts/processor.js';

test('retiring a batch inspects only each file ownership rather than all remaining files', () => {
  const processor = new TranscriptEventProcessor();
  let reads = 0;
  const files: TranscriptFileContext[] = [];
  for (let index = 0; index < 200; index++) {
    let pendingTools = { ['watch:session-' + index]: {} };
    const file = { get pendingTools() { reads++; return pendingTools; }, set pendingTools(value) { pendingTools = value; } };
    files.push(file); processor.registerFileContext(file);
  }
  reads = 0;
  for (const file of files) processor.retireFileContext(file);
  expect(reads).toBeLessThanOrEqual(800);
  expect(files.every(file => Object.keys(file.pendingTools!).length === 0)).toBe(true);
});
