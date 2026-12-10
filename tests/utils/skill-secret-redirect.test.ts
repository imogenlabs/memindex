import { expect, it } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const skill of ['cloud-sync', 'timeline-report', 'weekly-digests']) {
  it(skill + ' authenticates through the real helper after a settings redirect', async () => {
    const root = mkdtempSync(join(tmpdir(), 'skill-secret-'));
    const secret = 'a'.repeat(64);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/api/health') return Response.json({ proof: createHmac('sha256', secret).update('memindex-worker-identity:' + url.searchParams.get('challenge')).digest('hex') });
      return new Response(req.headers.get('X-Memindex-Secret') === secret ? 'authenticated' : 'refused');
    } });
    try {
      const data = join(root, 'active data');
      mkdirSync(join(root, '.memindex'), { recursive: true });
      mkdirSync(data);
      writeFileSync(join(root, '.memindex', 'settings.json'), JSON.stringify({ MEMINDEX_DATA_DIR: '~/active data' }));
      writeFileSync(join(data, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: server.port }));
      writeFileSync(join(data, 'worker-secret'), secret, { mode: 0o600 });
      const md = readFileSync(`plugin/skills/${skill}/SKILL.md`, 'utf8');
      let script = md.match(/```bash\n([\s\S]*?)```/)![1];
      script = script.replace(/^memcurl "http[^\n]+\n?/m, '');
      script += `\nmemcurl "http://127.0.0.1:${server.port}/api/test"\n`;
      const child = Bun.spawn(['bash', '-c', script], { env: { ...process.env, HOME: root, USERPROFILE: root, MEMINDEX_DATA_DIR: '', MEMINDEX_WORKER_PORT: '', MEMINDEX_SKILL_DIR: resolve('plugin/skills', skill) }, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ status, stderr, stdout }).toEqual({ status: 0, stderr: '', stdout: 'authenticated' });
    } finally { server.stop(true); removeTree(root, tmpdir()); }
  });
}
