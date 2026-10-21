import type { Server } from '../../src/services/server/Server.js';

export async function listenOnEphemeralPort(server: Server, host = '127.0.0.1'): Promise<number> {
  await server.listen(0, host);
  const address = server.getHttpServer()?.address();
  if (!address || typeof address === 'string') {
    throw new Error(`Expected a TCP listener on ${host}, got ${JSON.stringify(address)}`);
  }
  return address.port;
}
