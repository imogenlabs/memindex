import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('mode observation placeholders', () => {
  it('carry no bold field labels that observers echo into stored values', () => {
    const modesDir = join(import.meta.dir, '../../plugin/modes');
    const labelled: string[] = [];
    for (const file of readdirSync(modesDir).filter(f => f.endsWith('.json'))) {
      const prompts = JSON.parse(readFileSync(join(modesDir, file), 'utf-8')).prompts ?? {};
      for (const key of ['xml_title_placeholder', 'xml_subtitle_placeholder', 'xml_narrative_placeholder']) {
        if (/\*\*(title|subtitle|narrative)\*\*/.test(prompts[key] ?? '')) labelled.push(`${file}:${key}`);
      }
    }
    expect(labelled).toEqual([]);
  });
});
