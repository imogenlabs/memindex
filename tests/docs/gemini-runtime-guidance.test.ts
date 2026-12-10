import { expect, test } from 'bun:test';
import { readFileSync } from 'fs';

for (const file of ['docs/public/gemini-cli/setup.mdx', 'docs/hooks-and-integrations.md']) test(`${file} explains when Gemini prompts need a worker and when hosting holds them`, () => {
  const text = readFileSync(file, 'utf8').split(file.includes('setup') ? '## What is remembered' : '### Gemini CLI capture')[1];
  expect(text).toMatch(/worker runtime[^.]*prompts[^.]*worker/i);
  expect(text).toContain('MEMINDEX_SERVER_URL');
  expect(text).toContain('MEMINDEX_SERVER_API_KEY');
  expect(text).toContain('MEMINDEX_SERVER_PROJECT_ID');
  expect(text).toMatch(/server[^.]*unreachable[^.]*held|held[^.]*server[^.]*unreachable/i);
});
