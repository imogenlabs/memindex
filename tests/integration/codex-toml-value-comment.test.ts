import { describe, expect, it } from 'bun:test';
import { setTomlFeatureEnabled, setTomlPluginEnabled } from '../../src/services/integrations/CodexCliInstaller.js';

// config.toml is hand-edited, and the lines MemIndex rewrites are the ones a
// user is most likely to have annotated. Only the boolean is MemIndex's to
// change: rewriting the whole line dropped the trailing comment every time the
// installer or the updater touched the flag.
describe('Codex config.toml keeps the rest of the line it rewrites', () => {
  it('keeps a trailing comment on a plugin flag', () => {
    const input = [
      '[plugins."memindex@memindex"]',
      'enabled = false  # off until the plugin updates',
      '',
    ].join('\n');

    expect(setTomlPluginEnabled(input, 'memindex@memindex', true)).toBe([
      '[plugins."memindex@memindex"]',
      'enabled = true  # off until the plugin updates',
      '',
    ].join('\n'));
  });

  it('keeps a trailing comment on a feature flag and the spacing before it', () => {
    const input = '[features]\nhooks   = false   # see issue 1234\n';

    expect(setTomlFeatureEnabled(input, 'hooks', true)).toBe('[features]\nhooks   = true   # see issue 1234\n');
  });

  it('keeps a dotted assignment', () => {
    const input = 'plugins."memindex@memindex".enabled = false # pinned\n';

    expect(setTomlPluginEnabled(input, 'memindex@memindex', true))
      .toBe('plugins."memindex@memindex".enabled = true # pinned\n');
  });

  it('keeps the comment and the line ending of a CRLF file', () => {
    const input = '[features]\r\nhooks = false # see issue 1234\r\n';

    expect(setTomlFeatureEnabled(input, 'hooks', true)).toBe('[features]\r\nhooks = true # see issue 1234\r\n');
  });
});
