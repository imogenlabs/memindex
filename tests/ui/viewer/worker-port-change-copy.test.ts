import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('ContextSettingsModal Worker Port guidance', () => {
  it('instructs stopping the worker before changing the port and starting it afterward', () => {
    const source = readFileSync(
      join(import.meta.dir, '../../../src/ui/viewer/components/ContextSettingsModal.tsx'),
      'utf-8',
    );
    const block = source.match(/label="Worker Port"[\s\S]*?<\/FormField>/)?.[0];
    expect(block).toBeDefined();
    expect(block).toContain('stop the worker');
    expect(block).toContain('start the worker');
    expect(block).not.toContain('then restart the worker');
  });
});
