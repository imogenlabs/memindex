import { describe, it, expect } from 'bun:test';
import { snapshotDescendants, type ProcessRow } from '../integration/helpers/process-tree.js';

// Windows reuses PIDs, and its system processes keep the parent PID of a parent that exited at boot.
// When a fixture process gets that PID, the system processes look like its children.
describe('descendant snapshot ignores Windows system processes', () => {
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1, name: 'node.exe', startToken: '20261213100000.000000' },
    { pid: 200, ppid: 100, name: 'chroma-mcp.exe', startToken: '20261213100001.000000' },
    { pid: 2672, ppid: 200, name: 'csrss.exe', startToken: '20261213080000.000000' },
    { pid: 6112, ppid: 200, name: 'winlogon.exe', startToken: '20261213080001.000000' },
    { pid: 5584, ppid: 6112, name: 'fontdrvhost.exe', startToken: '20261213080002.000000' },
    { pid: 3452, ppid: 6112, name: 'dwm.exe', startToken: '20261213080003.000000' },
    { pid: 300, ppid: 200, name: 'python.exe', startToken: '20261213100002.000000' },
  ];

  it('reports the real descendants and none of the system processes', () => {
    const found = snapshotDescendants(100, undefined, rows).map(p => p.name).sort();
    expect(found).toEqual(['chroma-mcp.exe', 'python.exe']);
  });

  it('matches system process names regardless of case', () => {
    const upper = rows.map(r => (r.name === 'csrss.exe' ? { ...r, name: 'CSRSS.EXE' } : r));
    const found = snapshotDescendants(100, undefined, upper).map(p => p.name);
    expect(found).not.toContain('CSRSS.EXE');
  });

  it('does not walk below a Windows system process linked to a fixture by a reused PID', () => {
    const reused: ProcessRow[] = [
      { pid: 100, ppid: 1, name: 'node.exe', startToken: '20261213100000.000000' },
      { pid: 200, ppid: 100, name: 'chroma-mcp.exe', startToken: '20261213100001.000000' },
      { pid: 640, ppid: 100, name: 'services.exe', startToken: '20261213080000.000000' },
      { pid: 700, ppid: 640, name: 'svchost.exe', startToken: '20261213080001.000000' },
      { pid: 7236, ppid: 700, name: 'Runner.Listener.exe', startToken: '20261213080500.000000' },
      { pid: 868, ppid: 640, name: 'LsaIso.exe', startToken: '20261213080002.000000' },
    ];
    const found = snapshotDescendants(100, undefined, reused).map(p => p.name).sort();
    expect(found).toEqual(['chroma-mcp.exe']);
  });
});
