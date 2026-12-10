import { expect, it } from 'bun:test';
import * as runtime from '../src/npx-cli/install/setup-runtime.js';

it('honors uppercase HTTP_PROXY and NO_PROXY for runtime downloads', async () => {
  const seen: string[] = [];
  const proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) { seen.push(req.url); return new Response('proxied runtime'); } });
  const direct = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { return new Response('direct runtime'); } });
  try {
    const env = { PATH: process.env.PATH, HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, NO_PROXY: '127.0.0.1' };
    const download = (runtime as any).downloadRuntimeAsset;
    expect((await download('http://runtime.invalid/archive', 2000, env)).toString()).toBe('proxied runtime');
    expect((await download(`http://127.0.0.1:${direct.port}/archive`, 2000, env)).toString()).toBe('direct runtime');
    expect(seen).toEqual(['http://runtime.invalid/archive']);
  } finally { proxy.stop(true); direct.stop(true); }
});

it('uses HTTPS_PROXY to establish the download tunnel', async () => {
  const { createServer } = await import('node:http');
  const proxy = createServer();
  const targets: string[] = [];
  proxy.on('connect', (req, socket) => {
    targets.push(req.url ?? '');
    socket.end('HTTP/1.1 502 Fixture Refusal\r\nContent-Length: 0\r\n\r\n');
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const address = proxy.address() as { port: number };
    await expect((runtime as any).downloadRuntimeAsset('https://runtime.invalid/archive', 2000, { PATH: process.env.PATH, HTTPS_PROXY: `http://127.0.0.1:${address.port}` })).rejects.toThrow();
    expect(targets).toEqual(['runtime.invalid:443']);
  } finally { await new Promise<void>((resolve, reject) => proxy.close(error => error ? reject(error) : resolve())); }
});
