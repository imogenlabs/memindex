import { describe, expect, it, mock } from 'bun:test';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';

const options: ServerOptions = {
  getInitializationComplete: () => true,
  getMcpReady: () => true,
  onShutdown: async () => {},
  onRestart: async () => {},
  workerPath: '/test/worker-service.cjs',
  getAiStatus: () => ({ provider: 'claude', authMethod: 'cli', lastInteraction: null }),
};

describe('server terminal route guards', () => {
  it('refuses to register a route after the terminal handlers', () => {
    const server = new Server(options);
    server.finalizeRoutes();
    const setup = mock(() => {});
    class LateRoutes { setupRoutes = setup; }
    expect(() => server.registerRoutes(new LateRoutes())).toThrow(/LateRoutes after finalizeRoutes/);
    expect(setup).not.toHaveBeenCalled();
  });

  it('exposes finalization state and refuses a second call', () => {
    const server = new Server(options);
    expect(server.routesFinalized).toBe(false);
    server.finalizeRoutes();
    expect(server.routesFinalized).toBe(true);
    expect(() => server.finalizeRoutes()).toThrow(/already called/);
  });
});
