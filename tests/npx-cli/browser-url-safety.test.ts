import { expect, it } from 'bun:test';
import { openInBrowser, openerFor } from '../../src/npx-cli/commands/viewer.js';

it('refuses unsafe URL schemes before invoking the platform opener', async () => {
  const opener = { command: process.execPath, args: ['-e', 'process.exit(0)'] };
  for (const url of ['javascript:alert(1)', 'file:///tmp/a', 'data:text/plain,hello', 'invalid']) {
    expect(await openInBrowser(url, 1500, opener)).toBe(false);
  }
  expect(await openInBrowser('https://example.test/?a=1&b=2', 1500, opener)).toBe(true);
});

it('passes Windows URLs as one argument to an opener without cmd parsing', () => {
  const url = 'https://example.test/?a=1&b=2';
  const opener = openerFor('win32', url);
  expect(opener.command).not.toMatch(/^cmd(?:\.exe)?$/i);
  expect(opener.args.at(-1)).toBe(url);
});
