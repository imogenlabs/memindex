import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

it('configuration mode examples match their labels and a shipped mode', () => {
  const configuration = readFileSync('docs/public/configuration.mdx', 'utf8');
  const examples = [...configuration.matchAll(/\*\*([^*]+) Mode:\*\*\s*```json\s*(\{[^`]+\})\s*```/g)];
  expect(examples.length).toBeGreaterThan(0);
  for (const [, label, json] of examples) {
    const modeId = JSON.parse(json).MEMINDEX_MODE;
    const mode = JSON.parse(readFileSync(`plugin/modes/${modeId}.json`, 'utf8'));
    for (const word of label.toLowerCase().split(/\s+/)) {
      expect(mode.name.toLowerCase(), `${label} example selects ${modeId}`).toContain(word);
    }
  }
});
