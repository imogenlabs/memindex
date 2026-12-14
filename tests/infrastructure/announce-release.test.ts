import { describe, it, expect } from 'bun:test';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { notesFrom, compose, build } = require('../../scripts/announce-release.cjs');

const URL = 'https://github.com/imogenlabs/memindex/releases/tag/v1.8.7';

describe('release announcement message', () => {
  it('lists each changelog entry under the version and leaves out headings and the receipt', () => {
    const body = '### Added\n\n- Chroma: a new mode.\n\n### Fixed\n\n- Search: matches every term\n  in any order.\n\n<!-- announced in Discord: message 1 (run 2) -->';
    expect(notesFrom(body)).toEqual(['Chroma: a new mode.', 'Search: matches every term in any order.']);
    const { message } = build('v1.8.7', body, URL);
    expect(message).toStartWith('**MemIndex 1.8.7 is out.**');
    expect(message).toContain('- Search: matches every term in any order.');
    expect(message).toContain(URL);
    expect(message).not.toContain('announced in Discord');
  });

  it('drops whole entries to stay within one Discord message and says how many', () => {
    const notes = Array.from({ length: 40 }, (_, i) => `Fixed thing number ${i} with a long enough description to add up quickly.`);
    const message = compose('v1.8.7', notes, URL);
    expect(message.length).toBeLessThanOrEqual(2000);
    expect(message).toMatch(/- And \d+ more in the full notes\./);
  });

  it('refuses a ticket key or a commit hash, and a release with no entries', () => {
    const key = 'AMEM-' + '12';
    expect(build('v1.8.7', `- Fixed ${key} flake.`, URL).reason).toContain(key);
    expect(build('v1.8.7', '- Reverted 42b3b4a98.', URL).reason).toContain('42b3b4a98');
    expect(build('v1.8.7', '### Fixed\n', URL).reason).toContain('no entries');
    expect(build('v1.8', '- A fix.', URL).reason).toContain('not a release tag');
  });

  it('lets technical terms and plain numbers through', () => {
    expect(build('v1.8.7', '- Hashes use SHA-256 and text is UTF-8.', URL).reason).toBeUndefined();
    expect(build('v1.8.7', '- Search now handles 10000000 records.', URL).reason).toBeUndefined();
    expect(build('v1.8.7', '- Reverted commit 8872084.', URL).reason).toContain('8872084');
  });
});
