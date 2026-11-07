import { describe, it, expect } from 'bun:test';
import { getGooseConfigPath } from '../../src/services/integrations/McpIntegrations.js';

describe('Goose config location', () => {
  it('uses %APPDATA%\\Block\\goose\\config on Windows', () => {
    const env = { APPDATA: String.raw`C:\Users\Alice\AppData\Roaming` };
    expect(getGooseConfigPath('win32', env, String.raw`C:\Users\Alice`)).toBe(
      String.raw`C:\Users\Alice\AppData\Roaming\Block\goose\config\config.yaml`,
    );
  });

  it('falls back to the default Roaming folder when APPDATA is not set', () => {
    expect(getGooseConfigPath('win32', {}, String.raw`C:\Users\Alice`)).toBe(
      String.raw`C:\Users\Alice\AppData\Roaming\Block\goose\config\config.yaml`,
    );
  });

  it('keeps ~/.config/goose on macOS and Linux', () => {
    expect(getGooseConfigPath('darwin', {}, '/Users/alice')).toBe('/Users/alice/.config/goose/config.yaml');
    expect(getGooseConfigPath('linux', { APPDATA: 'ignored' }, '/home/alice')).toBe('/home/alice/.config/goose/config.yaml');
  });
});
