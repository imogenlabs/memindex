import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { resolveOmpWorkerPort } from '../../integrations/omp/hooks/memindex.ts';
import { resolveOpenClawWorkerPort } from '../../integrations/openclaw/src/index.ts';
import { removeTree } from '../../src/shared/safe-remove.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, dirname(root)); });

for (const [name, resolvePort] of [
  ['OMP', resolveOmpWorkerPort], ['OpenClaw', resolveOpenClawWorkerPort],
] as const) {
  describe(`${name} Windows port discovery`, () => {
    function fixture() {
      const dataDir = mkdtempSync(join(tmpdir(), 'memindex-windows-client-'));
      roots.push(dataDir);
      mkdirSync(join(dataDir, 'state'));
      const home = 'C:\\Users\\PortClient';
      const defaultPort = 39000 + createHash('sha256').update(win32.resolve(home).toLowerCase()).digest().readUInt32BE(0) % 500;
      const options = { dataDir, home, platform: 'win32' as const, env: {}, isolated: false };
      const save = (port: number, usual = defaultPort) => writeFileSync(join(dataDir, 'state/worker-port.json'), JSON.stringify({ port, defaultPort: usual }));
      return { dataDir, defaultPort, options, save };
    }

    it('follows a saved replacement and rereads a later choice', () => {
      const { options, save, defaultPort } = fixture();
      expect(resolvePort(options)).toBe(defaultPort);
      save(51001);
      expect(resolvePort(options)).toBe(51001);
      save(51002);
      expect(resolvePort(options)).toBe(51002);
    });

    it('keeps explicit environment and file ports', () => {
      const { dataDir, options, save } = fixture();
      save(51001);
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '52001' }));
      expect(resolvePort(options)).toBe(52001);
      expect(resolvePort({ ...options, env: { MEMINDEX_WORKER_PORT: '52002' } })).toBe(52002);
    });

    it('ignores another user, invalid state, isolated homes and other platforms', () => {
      const { options, save, defaultPort } = fixture();
      save(51001, defaultPort + 1);
      expect(resolvePort(options)).toBe(defaultPort);
      save(40001);
      expect(resolvePort(options)).toBe(defaultPort);
      save(51001);
      expect(resolvePort({ ...options, isolated: true })).toBe(defaultPort);
      expect(resolvePort({ ...options, platform: 'darwin' })).toBe(name === 'OpenClaw' ? 38777 : 38700 + ((process.getuid?.() ?? 77) % 100));
    });
  });
}
