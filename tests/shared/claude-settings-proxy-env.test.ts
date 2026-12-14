import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { addMissingClaudeSettingsEnv } from '../../src/shared/claude-settings-env.js';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) removeTree(dir, tmpdir()); });

function settings(env: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'memindex-proxy-env-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env }));
  return dir;
}

describe('Claude settings proxy inheritance', () => {
  it('fills all supported proxy settings through the spawn environment', () => {
    const env: Record<string, string> = {};
    addMissingClaudeSettingsEnv(env, settings({
      ALL_PROXY: 'socks5://localhost:9000', all_proxy: 'socks5://localhost:9000',
      NODE_USE_ENV_PROXY: '1', npm_config_proxy: 'http://localhost:9000',
      npm_config_https_proxy: 'http://localhost:9000', npm_config_noproxy: 'localhost',
      ANTHROPIC_API_KEY: 'do-not-inherit', CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    }));
    const result = sanitizeEnv(env);
    expect(result.ALL_PROXY).toBe('socks5://localhost:9000');
    expect(result.NODE_USE_ENV_PROXY).toBe('1');
    expect(result.npm_config_proxy).toBe('http://localhost:9000');
    expect(result.npm_config_https_proxy).toBe('http://localhost:9000');
    expect(result.npm_config_noproxy).toBe('localhost');
    expect(result.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe('1');
  });

  it('preserves an explicit empty worker proxy setting', () => {
    const env = { HTTPS_PROXY: '' };
    addMissingClaudeSettingsEnv(env, settings({ HTTPS_PROXY: 'http://localhost:9000' }));
    expect(env.HTTPS_PROXY).toBe('');
  });

  it('forwards NODE_EXTRA_CA_CERTS from Claude settings while preserving already-exported values', () => {
    const env: Record<string, string> = {};
    addMissingClaudeSettingsEnv(env, settings({ NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem' }));
    expect(sanitizeEnv(env).NODE_EXTRA_CA_CERTS).toBe('/etc/ssl/corp-ca.pem');

    const exported: Record<string, string> = { NODE_EXTRA_CA_CERTS: '/etc/ssl/exported-ca.pem' };
    addMissingClaudeSettingsEnv(exported, settings({ NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem' }));
    expect(exported.NODE_EXTRA_CA_CERTS).toBe('/etc/ssl/exported-ca.pem');
  });

  it('does not let lowercase node_extra_ca_certs suppress NODE_EXTRA_CA_CERTS on case-sensitive platforms', () => {
    const env: Record<string, string> = { node_extra_ca_certs: '/tmp/ignored.pem' };
    addMissingClaudeSettingsEnv(env, settings({ NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem' }));
    if (process.platform === 'win32') {
      expect(env.NODE_EXTRA_CA_CERTS).toBeUndefined();
    } else {
      expect(env.NODE_EXTRA_CA_CERTS).toBe('/etc/ssl/corp-ca.pem');
    }
  });
});
