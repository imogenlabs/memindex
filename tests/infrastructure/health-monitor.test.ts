import { describe, it, expect, beforeEach, afterEach, mock, spyOn } from 'bun:test';
import net from 'net';
import {
  isPortInUse,
  classifyPortOccupancy,
  probePortBind,
  waitForHealth,
  waitForPortFree,
  getRunningWorkerVersion,
  checkVersionMatch,
  httpShutdown
} from '../../src/services/infrastructure/index.js';
import { logger } from '../../src/utils/logger.js';

describe('HealthMonitor', () => {
  const originalFetch = global.fetch;
  const originalWorkerHost = process.env.MEMINDEX_WORKER_HOST;

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalWorkerHost === undefined) {
      delete process.env.MEMINDEX_WORKER_HOST;
    } else {
      process.env.MEMINDEX_WORKER_HOST = originalWorkerHost;
    }
  });

  describe('isPortInUse', () => {

    it('should return true for occupied port (EADDRINUSE)', async () => {
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'error') {
            setTimeout(() => cb({ code: 'EADDRINUSE' }), 0);
          }
        }),
        listen: mock(() => {})
      }));
      
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const result = await isPortInUse(38777);

      expect(result).toBe(true);
      expect(net.createServer).toHaveBeenCalled();
      
      spy.mockRestore();
    });

    it('should return false for free port (listening succeeds)', async () => {
      const closeMock = mock((cb: Function) => cb());
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'listening') {
            setTimeout(() => cb(), 0);
          }
        }),
        listen: mock(() => {}),
        close: closeMock
      }));
      
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const result = await isPortInUse(39999);

      expect(result).toBe(false);
      expect(net.createServer).toHaveBeenCalled();
      expect(closeMock).toHaveBeenCalled();
      
      spy.mockRestore();
    });

    it('should honor configured worker host when probing port occupancy', async () => {
      process.env.MEMINDEX_WORKER_HOST = '127.0.0.2';
      const closeMock = mock((cb: Function) => cb());
      const listenMock = mock(() => {});
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'listening') {
            setTimeout(() => cb(), 0);
          }
        }),
        listen: listenMock,
        close: closeMock
      }));

      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const result = await isPortInUse(38777);

      expect(result).toBe(false);
      expect(listenMock).toHaveBeenCalledWith(38777, '127.0.0.2');

      spy.mockRestore();
    });

    it('should treat other socket errors as in use (indeterminate is never free)', async () => {
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'error') {
            setTimeout(() => cb({ code: 'EMFILE' }), 0);
          }
        }),
        listen: mock(() => {}),
        close: mock(() => {}),
      }));

      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const result = await isPortInUse(38777);

      expect(result).toBe(true);

      spy.mockRestore();
    });

    it('should treat an inconclusive socket probe as occupied after its deadline', async () => {
      const closeMock = mock(() => {});
      const createServerMock = mock(() => ({
        once: mock(() => {}),
        listen: mock(() => {}),
        close: closeMock,
      }));
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const start = Date.now();
      const result = await isPortInUse(38777, 50);
      const elapsed = Date.now() - start;

      expect(result).toBe(true);
      expect(elapsed).toBeLessThan(1000);
      expect(closeMock).toHaveBeenCalled();
      spy.mockRestore();
    });

    it('should fall through to socket probe on Windows when health check fails and port is actually in use (zombie port)', async () => {
      const origPlatform = process.platform;
      try {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

        global.fetch = mock(() => Promise.reject(new Error('fetch failed')));

        const createServerMock = mock(() => ({
          once: mock((event: string, cb: Function) => {
            if (event === 'error') {
              setTimeout(() => cb({ code: 'EADDRINUSE' }), 0);
            }
          }),
          listen: mock(() => {}),
        }));

        const netSpy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

        const result = await isPortInUse(38777);

        expect(result).toBe(true);
        expect(global.fetch).toHaveBeenCalled();
        expect(net.createServer).toHaveBeenCalled();

        netSpy.mockRestore();
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
      }
    });

    it('should probe Windows health through an abortable signal so a ghost listener cannot hang it (#3603)', async () => {
      const origPlatform = process.platform;
      let restoreNet: (() => void) | undefined;
      try {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

        const inits: Array<RequestInit | undefined> = [];
        const fetchMock = mock((_url: string, init?: RequestInit) => {
          inits.push(init);
          const abortError = new Error('The operation was aborted due to timeout');
          abortError.name = 'TimeoutError';
          return Promise.reject(abortError);
        });
        global.fetch = fetchMock as any;

        const createServerMock = mock(() => ({
          once: mock((event: string, cb: Function) => {
            if (event === 'error') setTimeout(() => cb({ code: 'EADDRINUSE' }), 0);
          }),
          listen: mock(() => {}),
        }));

        const netSpy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);
        restoreNet = () => netSpy.mockRestore();

        const result = await isPortInUse(38777);

        expect(inits.length).toBeGreaterThan(0);
        expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
        expect(result).toBe(true);
        expect(net.createServer).toHaveBeenCalled();
      } finally {
        restoreNet?.();
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
      }
    });

    it('should fall through to socket probe on Windows when health check fails and port is actually free', async () => {
      const origPlatform = process.platform;
      try {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

        global.fetch = mock(() => Promise.reject(new Error('ECONNREFUSED')));

        const closeMock = mock((cb: Function) => cb());
        const createServerMock = mock(() => ({
          once: mock((event: string, cb: Function) => {
            if (event === 'listening') {
              setTimeout(() => cb(), 0);
            }
          }),
          listen: mock(() => {}),
          close: closeMock,
        }));

        const netSpy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

        const result = await isPortInUse(39999);

        expect(result).toBe(false);
        expect(global.fetch).toHaveBeenCalled();
        expect(net.createServer).toHaveBeenCalled();
        expect(closeMock).toHaveBeenCalled();

        netSpy.mockRestore();
      } finally {
        Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
      }
    });
  });

  describe('classifyPortOccupancy', () => {
    const mockServer = (event: 'error' | 'listening', value?: unknown, closeError?: Error) => {
      const close = mock((callback?: (error?: Error) => void) => callback?.(closeError));
      const server = {
        once: mock((name: string, callback: (value?: unknown) => void) => {
          if (name === event) setTimeout(() => callback(value), 0);
        }),
        listen: mock(() => {}),
        close,
      };
      return { server, close };
    };

    it('distinguishes occupied, free, unbindable, and every other outcome', async () => {
      const cases = [
        { event: 'error' as const, value: { code: 'EADDRINUSE' }, expected: 'occupied' },
        { event: 'listening' as const, expected: 'free' },
        { event: 'error' as const, value: { code: 'EACCES' }, expected: 'unbindable' },
        { event: 'error' as const, value: { code: 'EADDRNOTAVAIL' }, expected: 'unbindable' },
        { event: 'error' as const, value: { code: 'EMFILE' }, expected: 'indeterminate' },
      ];
      for (const testCase of cases) {
        const { server, close } = mockServer(testCase.event, testCase.value);
        const spy = spyOn(net, 'createServer').mockImplementation(() => server as any);
        expect(await classifyPortOccupancy(38777, 100)).toBe(testCase.expected);
        if (testCase.expected === 'free') expect(close).toHaveBeenCalledTimes(1);
        spy.mockRestore();
      }
    });

    it('reports the errno of an unbindable port, and never calls that port in use', async () => {
      const { server } = mockServer('error', { code: 'EADDRNOTAVAIL' });
      const spy = spyOn(net, 'createServer').mockImplementation(() => server as any);
      try {
        expect(await probePortBind(38777, 100)).toEqual({ occupancy: 'unbindable', bindErrorCode: 'EADDRNOTAVAIL' });
        expect(await isPortInUse(38777, 100)).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it('binds a real address that is not this machine\'s as unbindable', async () => {
      process.env.MEMINDEX_WORKER_HOST = '192.0.2.1';
      expect(await probePortBind(37988, 1000)).toEqual({ occupancy: 'unbindable', bindErrorCode: 'EADDRNOTAVAIL' });
    });

    it('treats close failure and synchronous listen failure as indeterminate', async () => {
      const closeFailure = mockServer('listening', undefined, new Error('close failed'));
      const closeSpy = spyOn(net, 'createServer').mockImplementation(() => closeFailure.server as any);
      expect(await classifyPortOccupancy(38777, 100)).toBe('indeterminate');
      expect(closeFailure.close).toHaveBeenCalledTimes(1);
      closeSpy.mockRestore();

      const listenFailure = {
        once: mock(() => {}),
        listen: mock(() => { throw new Error('listen failed'); }),
        close: mock(() => {}),
      };
      const listenSpy = spyOn(net, 'createServer').mockImplementation(() => listenFailure as any);
      expect(await classifyPortOccupancy(38777, 100)).toBe('indeterminate');
      expect(listenFailure.close).toHaveBeenCalledTimes(1);
      listenSpy.mockRestore();
    });

    it('uses a real local listener to distinguish occupied from free', async () => {
      process.env.MEMINDEX_WORKER_HOST = '127.0.0.1';
      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      let port: number;
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test listener did not expose a TCP address');
        port = address.port;
        expect(await classifyPortOccupancy(port, 1000)).toBe('occupied');
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
      expect(await classifyPortOccupancy(port!, 1000)).toBe('free');
    });

    it('closes a listener that starts after the timeout has settled the result', async () => {
      let listeningCallback: (() => void) | undefined;
      let listening = false;
      const close = mock((callback?: (error?: Error) => void) => {
        if (listening) callback?.();
      });
      const server = {
        once: mock((event: string, callback: () => void) => {
          if (event === 'listening') listeningCallback = callback;
        }),
        listen: mock(() => setTimeout(() => {
          listening = true;
          listeningCallback?.();
        }, 20)),
        close,
      };
      const createServerSpy = spyOn(net, 'createServer').mockImplementation(() => server as any);
      expect(await classifyPortOccupancy(38777, 5)).toBe('indeterminate');
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(close).toHaveBeenCalledTimes(2);
      createServerSpy.mockRestore();
    });

    it('bounds synchronous throws, timeout, and zero budget', async () => {
      const throwSpy = spyOn(net, 'createServer').mockImplementation(() => { throw new Error('setup failed'); });
      expect(await classifyPortOccupancy(38777, 100)).toBe('indeterminate');
      throwSpy.mockRestore();

      const timeoutServer = {
        once: mock(() => {}),
        listen: mock(() => {}),
        close: mock(() => {}),
      };
      const timeoutSpy = spyOn(net, 'createServer').mockImplementation(() => timeoutServer as any);
      expect(await classifyPortOccupancy(38777, 10)).toBe('indeterminate');
      expect(timeoutServer.close).toHaveBeenCalledTimes(1);
      expect(await classifyPortOccupancy(38777, 0)).toBe('indeterminate');
      timeoutSpy.mockRestore();
    });
  });

  describe('httpShutdown', () => {
    let errorSpy: ReturnType<typeof spyOn> | null = null;
    let debugSpy: ReturnType<typeof spyOn> | null = null;

    afterEach(() => {
      errorSpy?.mockRestore();
      debugSpy?.mockRestore();
      errorSpy = null;
      debugSpy = null;
    });

    it('treats a Bun-shaped ConnectionRefused as worker-already-stopped, not an unexpected failure', async () => {
      const bunRefusal = Object.assign(
        new Error('Unable to connect. Is the computer able to access the url?'),
        { code: 'ConnectionRefused' }
      );
      global.fetch = mock(() => Promise.reject(bunRefusal));
      errorSpy = spyOn(logger, 'error').mockImplementation(() => {});
      debugSpy = spyOn(logger, 'debug').mockImplementation(() => {});

      const result = await httpShutdown(39999);

      expect(result).toBe(false);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalled();
    });

    it('treats an undici-shaped fetch failed with cause ECONNREFUSED as worker-already-stopped', async () => {
      const undiciRefusal = new TypeError('fetch failed');
      (undiciRefusal as { cause?: unknown }).cause = Object.assign(
        new Error('connect ECONNREFUSED 127.0.0.1:39999'),
        { code: 'ECONNREFUSED' }
      );
      global.fetch = mock(() => Promise.reject(undiciRefusal));
      errorSpy = spyOn(logger, 'error').mockImplementation(() => {});
      debugSpy = spyOn(logger, 'debug').mockImplementation(() => {});

      const result = await httpShutdown(39999);

      expect(result).toBe(false);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalled();
    });

    it('still logs genuinely unexpected shutdown failures at error level', async () => {
      global.fetch = mock(() => Promise.reject(new Error('TLS handshake exploded')));
      errorSpy = spyOn(logger, 'error').mockImplementation(() => {});

      const result = await httpShutdown(39999);

      expect(result).toBe(false);
      expect(errorSpy).toHaveBeenCalled();
    });
  });

  describe('waitForHealth', () => {
    it('should succeed immediately when server responds', async () => {
      global.fetch = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('')
      } as unknown as Response));

      const start = Date.now();
      const result = await waitForHealth(38777, 5000);
      const elapsed = Date.now() - start;

      expect(result).toBe(true);
      expect(elapsed).toBeLessThan(1000);
    });

    it('should timeout when no server responds', async () => {
      global.fetch = mock(() => Promise.reject(new Error('ECONNREFUSED')));

      const start = Date.now();
      const result = await waitForHealth(39999, 1500);
      const elapsed = Date.now() - start;

      expect(result).toBe(false);
      expect(elapsed).toBeGreaterThanOrEqual(1400);
      expect(elapsed).toBeLessThan(2500);
    });

    it('should abort a fetch that never responds within the overall timeout', async () => {
      global.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error('expected an abort signal'));
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));

      const start = Date.now();
      const result = await waitForHealth(39999, 100);
      const elapsed = Date.now() - start;

      expect(result).toBe(false);
      expect(elapsed).toBeGreaterThanOrEqual(90);
      expect(elapsed).toBeLessThan(500);
    });

    it('should succeed after server becomes available', async () => {
      let callCount = 0;
      global.fetch = mock(() => {
        callCount++;
        if (callCount < 3) {
          return Promise.reject(new Error('ECONNREFUSED'));
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve('')
        } as unknown as Response);
      });

      const result = await waitForHealth(38777, 5000);

      expect(result).toBe(true);
      expect(callCount).toBeGreaterThanOrEqual(3);
    });

    it('should check health endpoint for liveness', async () => {
      const fetchMock = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('')
      } as unknown as Response));
      global.fetch = fetchMock;

      await waitForHealth(38777, 1000);

      const calls = fetchMock.mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0][0]).toBe('http://127.0.0.1:38777/api/health');
    });

    it('should honor configured worker host when polling health', async () => {
      process.env.MEMINDEX_WORKER_HOST = '127.0.0.2';
      const fetchMock = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('')
      } as unknown as Response));
      global.fetch = fetchMock;

      await waitForHealth(38777, 1000);

      expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.2:38777/api/health');
    });

    it('should normalize a localhost worker host to 127.0.0.1 when polling health', async () => {
      process.env.MEMINDEX_WORKER_HOST = 'localhost';
      const fetchMock = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('')
      } as unknown as Response));
      global.fetch = fetchMock;

      await waitForHealth(38777, 1000);

      expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:38777/api/health');
    });

    it('should use default timeout when not specified', async () => {
      global.fetch = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('')
      } as unknown as Response));

      const result = await waitForHealth(38777);

      expect(result).toBe(true);
    });
  });

  describe('checkVersionMatch', () => {
    it('reads the running worker version from /api/health, not /api/version', async () => {
      const fetchMock = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ version: '13.10.1' }))
      } as unknown as Response));
      global.fetch = fetchMock;

      const version = await getRunningWorkerVersion(38777);

      expect(version).toBe('13.10.1');
      expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:38777/api/health');
    });

    it('assumes match when the worker version is unavailable', async () => {
      global.fetch = mock(() => Promise.reject(new Error('ECONNREFUSED')));

      const result = await checkVersionMatch(39999, '13.12.0');

      expect(result.matches).toBe(true);
      expect(result.workerVersion).toBeNull();
    });

    it('assumes match when the caller-supplied expected version is unknown', async () => {
      global.fetch = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ version: '13.11.0' }))
      } as unknown as Response));

      const result = await checkVersionMatch(38777, null);

      expect(result.matches).toBe(true);
      expect(result.pluginVersion).toBe('unknown');
      expect(result.workerVersion).toBe('13.11.0');
    });

    it('detects a mismatch against the caller-supplied expected version', async () => {
      global.fetch = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ version: '13.11.0' }))
      } as unknown as Response));

      const result = await checkVersionMatch(38777, '13.12.0');

      expect(result.matches).toBe(false);
      expect(result.pluginVersion).toBe('13.12.0');
      expect(result.workerVersion).toBe('13.11.0');
    });

    it('detects a match against the caller-supplied expected version', async () => {
      global.fetch = mock(() => Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ version: '13.12.0' }))
      } as unknown as Response));

      const result = await checkVersionMatch(38777, '13.12.0');

      expect(result.matches).toBe(true);
      expect(result.pluginVersion).toBe('13.12.0');
      expect(result.workerVersion).toBe('13.12.0');
    });
  });

  describe('waitForPortFree', () => {
    it('should return true immediately when port is already free', async () => {
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'listening') setTimeout(() => cb(), 0);
        }),
        listen: mock(() => {}),
        close: mock((cb: Function) => cb())
      }));
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const start = Date.now();
      const result = await waitForPortFree(39999, 5000);
      const elapsed = Date.now() - start;

      expect(result).toBe(true);
      expect(elapsed).toBeLessThan(1000);
      spy.mockRestore();
    });

    it('should timeout when port remains occupied', async () => {
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'error') setTimeout(() => cb({ code: 'EADDRINUSE' }), 0);
        }),
        listen: mock(() => {})
      }));
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const start = Date.now();
      const result = await waitForPortFree(38777, 1500);
      const elapsed = Date.now() - start;

      expect(result).toBe(false);
      expect(elapsed).toBeGreaterThanOrEqual(1400);
      expect(elapsed).toBeLessThan(2500);
      spy.mockRestore();
    });

    it('should honor the caller deadline when a socket probe never settles', async () => {
      const closeMock = mock(() => {});
      const createServerMock = mock(() => ({
        once: mock(() => {}),
        listen: mock(() => {}),
        close: closeMock,
      }));
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const start = Date.now();
      const result = await waitForPortFree(38777, 50);
      const elapsed = Date.now() - start;

      expect(result).toBe(false);
      expect(elapsed).toBeLessThan(1000);
      expect(closeMock).toHaveBeenCalled();
      spy.mockRestore();
    });

    it('should honor the caller deadline after a non-ok Windows health probe falls back to the socket', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

      const fetchMock = mock(() => Promise.resolve({ ok: false, status: 503 } as Response));
      global.fetch = fetchMock;
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'error') setTimeout(() => cb({ code: 'EADDRINUSE' }), 0);
        }),
        listen: mock(() => {}),
        close: mock(() => {}),
      }));
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      try {
        const start = Date.now();
        const result = await waitForPortFree(38777, 50);
        const elapsed = Date.now() - start;

        expect(result).toBe(false);
        expect(elapsed).toBeLessThan(1000);
        expect(String(fetchMock.mock.calls[0][0])).toEndWith(':38777/api/health');
        expect(net.createServer).toHaveBeenCalled();
      } finally {
        spy.mockRestore();
        Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      }
    });

    it('should succeed when port becomes free', async () => {
      let callCount = 0;
      const spy = spyOn(net, 'createServer').mockImplementation(() => ({
        once: mock((event: string, cb: Function) => {
          callCount++;
          if (callCount < 3) {
            if (event === 'error') setTimeout(() => cb({ code: 'EADDRINUSE' }), 0);
          } else {
            if (event === 'listening') setTimeout(() => cb(), 0);
          }
        }),
        listen: mock(() => {}),
        close: mock((cb: Function) => cb())
      } as any));

      const result = await waitForPortFree(38777, 5000);

      expect(result).toBe(true);
      expect(callCount).toBeGreaterThanOrEqual(3);
      spy.mockRestore();
    });

    it('should use default timeout when not specified', async () => {
      const createServerMock = mock(() => ({
        once: mock((event: string, cb: Function) => {
          if (event === 'listening') setTimeout(() => cb(), 0);
        }),
        listen: mock(() => {}),
        close: mock((cb: Function) => cb())
      }));
      const spy = spyOn(net, 'createServer').mockImplementation(createServerMock as any);

      const result = await waitForPortFree(39999);

      expect(result).toBe(true);
      spy.mockRestore();
    });
  });
});
