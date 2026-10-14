import { expect, it } from 'bun:test';
import { createServer, type AddressInfo } from 'node:net';
import { ServerClient, ServerClientError } from '../../src/services/hooks/server-client.js';

it('keeps a success-body timeout eligible for hook fallback', async () => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"session":'));
        timer = setTimeout(() => { controller.enqueue(new TextEncoder().encode('{}}')); controller.close(); }, 1000);
      }, cancel() { if (timer) clearTimeout(timer); },
    }), { headers: { 'content-type': 'application/json' } });
  } });
  try {
    const client = new ServerClient({ serverBaseUrl: server.url.toString(), apiKey: 'fixture', timeoutMs: 100 });
    let error: unknown;
    try { await client.startSession({ projectId: 'fixture' }); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(ServerClientError);
    expect((error as ServerClientError).kind).toBe('timeout');
    expect((error as ServerClientError).isFallbackEligible()).toBe(true);
  } finally { if (timer) clearTimeout(timer); server.stop(true); }
});

it('keeps a disconnected success body eligible for hook fallback', async () => {
  // A raw socket that promises 100 bytes, sends 11 and hangs up. Erroring a Bun
  // ReadableStream instead is not a disconnect everywhere: on macOS Bun closes the
  // chunked body cleanly, so the client sees truncated JSON, not a dropped link.
  const server = createServer(socket => {
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n{"session":');
      setTimeout(() => socket.destroy(), 50);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const client = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${port}/`, apiKey: 'fixture', timeoutMs: 1000 });
    let error: unknown;
    try { await client.startSession({ projectId: 'fixture' }); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(ServerClientError);
    expect((error as ServerClientError).kind).toBe('transport');
    expect((error as ServerClientError).isFallbackEligible()).toBe(true);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
