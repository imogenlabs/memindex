import { describe, expect, it } from 'bun:test';

import { viewerSshTunnelHint } from '../../src/shared/viewer-url.js';

describe('viewerSshTunnelHint', () => {
  it('prints the tunnel command with the server address on an SSH session', () => {
    const env = { SSH_CONNECTION: '203.0.113.9 50222 10.0.0.5 22' };
    expect(viewerSshTunnelHint(38701, undefined, env, 'michael')).toBe(
      'Over SSH? On your own machine run: ssh -L 38701:localhost:38701 michael@10.0.0.5  (use the address you normally ssh to if this one differs) then open http://localhost:38701/',
    );
  });

  it('adds -p when the SSH server is not on port 22', () => {
    const env = { SSH_CONNECTION: '203.0.113.9 50222 10.0.0.5 2222' };
    expect(viewerSshTunnelHint(38701, undefined, env, 'michael')).toContain('ssh -L 38701:localhost:38701 -p 2222 michael@10.0.0.5 ');
  });

  it('leaves out the user when none is known', () => {
    const env = { SSH_CONNECTION: '203.0.113.9 50222 10.0.0.5 22' };
    expect(viewerSshTunnelHint(38701, undefined, env, '')).toContain('ssh -L 38701:localhost:38701 10.0.0.5 ');
  });

  it('prints nothing outside an SSH session', () => {
    expect(viewerSshTunnelHint(38701, undefined, {}, 'michael')).toBe('');
  });

  it('prints nothing when SSH_CONNECTION is malformed', () => {
    expect(viewerSshTunnelHint(38701, undefined, { SSH_CONNECTION: '203.0.113.9' }, 'michael')).toBe('');
  });

  it('prints nothing when a public URL is configured', () => {
    const env = { SSH_CONNECTION: '203.0.113.9 50222 10.0.0.5 22' };
    expect(viewerSshTunnelHint(38701, 'https://mem.example.com', env, 'michael')).toBe('');
    expect(viewerSshTunnelHint(38701, undefined, { ...env, MEMINDEX_PUBLIC_URL: 'https://mem.example.com' }, 'michael')).toBe('');
  });
});
