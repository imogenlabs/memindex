import { removeTree } from '../../src/shared/safe-remove.js';
import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import path from 'path';
import http from 'http';
import type {
  GracefulShutdownConfig,
  ShutdownableService,
  CloseableClient,
  CloseableDatabase,
  PidInfo
} from '../../src/services/infrastructure/index.js';

const TEST_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'memindex-shutdown-test-'));
const PREVIOUS_DATA_DIR = process.env.MEMINDEX_DATA_DIR;
process.env.MEMINDEX_DATA_DIR = TEST_DATA_DIR;

const {
  performGracefulShutdown,
  writePidFile,
  readPidFile,
  removePidFile,
} = await import('../../src/services/infrastructure/index.js');
const { paths } = await import('../../src/shared/paths.js');
const { getSupervisor } = await import('../../src/supervisor/index.js');

const DATA_DIR = paths.dataDir();
const PID_FILE = paths.workerPid();

describe('GracefulShutdown', () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    mkdirSync(DATA_DIR, { recursive: true });
    removePidFile();

    Object.defineProperty(process, 'platform', {
      value: 'darwin',
      writable: true,
      configurable: true
    });
  });

  afterEach(() => {
    removePidFile();

    Object.defineProperty(process, 'platform', {
      value: originalPlatform,
      writable: true,
      configurable: true
    });
  });

  afterAll(() => {
    if (PREVIOUS_DATA_DIR === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = PREVIOUS_DATA_DIR;
    }
    if (DATA_DIR === TEST_DATA_DIR) {
      removeTree(TEST_DATA_DIR, tmpdir());
      mkdirSync(TEST_DATA_DIR, { recursive: true });
    } else {
      removeTree(TEST_DATA_DIR, tmpdir());
    }
  });

  it('resolves the PID file and supervisor registry into a temp dir, never the real ~/.memindex', () => {
    const realDataDir = path.join(homedir(), '.memindex');
    expect(DATA_DIR).not.toBe(realDataDir);
    expect(PID_FILE.startsWith(realDataDir + path.sep)).toBe(false);
    expect(paths.supervisorRegistry().startsWith(realDataDir + path.sep)).toBe(false);
  });

  describe('performGracefulShutdown', () => {
    it('should call shutdown steps in correct order', async () => {
      const callOrder: string[] = [];

      const mockServer = {
        closeAllConnections: mock(() => {
          callOrder.push('closeAllConnections');
        }),
        close: mock((cb: (err?: Error) => void) => {
          callOrder.push('serverClose');
          cb();
        })
      } as unknown as http.Server;

      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {
          callOrder.push('sessionManager.shutdownAll');
        })
      };

      const mockMcpClient: CloseableClient = {
        close: mock(async () => {
          callOrder.push('mcpClient.close');
        })
      };

      const mockDbManager: CloseableDatabase = {
        close: mock(async () => {
          callOrder.push('dbManager.close');
        })
      };

      const mockChromaMcpManager = {
        stop: mock(async () => {
          callOrder.push('chromaMcpManager.stop');
        })
      };

      const mockContextReader: CloseableClient = {
        close: mock(async () => { callOrder.push('contextReader.close'); })
      };

      writePidFile({ pid: 12345, port: 38777, startedAt: new Date().toISOString() });
      expect(existsSync(PID_FILE)).toBe(true);

      const config: GracefulShutdownConfig = {
        server: mockServer,
        sessionManager: mockSessionManager,
        mcpClient: mockMcpClient,
        contextReader: mockContextReader,
        dbManager: mockDbManager,
        chromaMcpManager: mockChromaMcpManager
      };

      await performGracefulShutdown(config);

      expect(callOrder).toContain('closeAllConnections');
      expect(callOrder).toContain('serverClose');
      expect(callOrder).toContain('sessionManager.shutdownAll');
      expect(callOrder).toContain('mcpClient.close');
      expect(callOrder).toContain('chromaMcpManager.stop');
      expect(callOrder).toContain('dbManager.close');
      expect(callOrder).toContain('contextReader.close');
      expect(callOrder.indexOf('serverClose')).toBeLessThan(callOrder.indexOf('contextReader.close'));
      expect(callOrder.indexOf('contextReader.close')).toBeLessThan(callOrder.indexOf('dbManager.close'));

      expect(callOrder.indexOf('serverClose')).toBeLessThan(callOrder.indexOf('closeAllConnections'));
      expect(callOrder.indexOf('serverClose')).toBeLessThan(callOrder.indexOf('sessionManager.shutdownAll'));

      expect(callOrder.indexOf('sessionManager.shutdownAll')).toBeLessThan(callOrder.indexOf('mcpClient.close'));

      expect(callOrder.indexOf('mcpClient.close')).toBeLessThan(callOrder.indexOf('dbManager.close'));

      expect(callOrder.indexOf('chromaMcpManager.stop')).toBeLessThan(callOrder.indexOf('dbManager.close'));
    }, 15000);

    it('should remove its OWN PID file during shutdown (owner guard)', async () => {
      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };

      writePidFile({ pid: process.pid, port: 38777, startedAt: new Date().toISOString() });
      expect(existsSync(PID_FILE)).toBe(true);

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager
      };

      await performGracefulShutdown(config);

      expect(existsSync(PID_FILE)).toBe(false);
    });

    it('should spare another process\'s PID file during shutdown (restart successor)', async () => {
      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };

      writePidFile({ pid: 99999, port: 38777, startedAt: new Date().toISOString() });
      expect(existsSync(PID_FILE)).toBe(true);

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager
      };

      await performGracefulShutdown(config);

      expect(existsSync(PID_FILE)).toBe(true);
      expect(readPidFile()!.pid).toBe(99999);
    });

    it('should handle missing optional services gracefully', async () => {
      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager
      };

      await expect(performGracefulShutdown(config)).resolves.toBeUndefined();

      expect(mockSessionManager.shutdownAll).toHaveBeenCalled();
    });

    it('should handle null server gracefully', async () => {
      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager
      };

      await expect(performGracefulShutdown(config)).resolves.toBeUndefined();
    });

    it('should call sessionManager.shutdownAll even without server', async () => {
      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager
      };

      await performGracefulShutdown(config);

      expect(mockSessionManager.shutdownAll).toHaveBeenCalledTimes(1);
    });

    it('should stop chroma server before database close', async () => {
      const callOrder: string[] = [];

      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {
          callOrder.push('sessionManager');
        })
      };

      const mockMcpClient: CloseableClient = {
        close: mock(async () => {
          callOrder.push('mcpClient');
        })
      };

      const mockDbManager: CloseableDatabase = {
        close: mock(async () => {
          callOrder.push('dbManager');
        })
      };

      const mockChromaMcpManager = {
        stop: mock(async () => {
          callOrder.push('chromaMcpManager');
        })
      };

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager,
        mcpClient: mockMcpClient,
        dbManager: mockDbManager,
        chromaMcpManager: mockChromaMcpManager
      };

      await performGracefulShutdown(config);

      expect(callOrder).toEqual(['sessionManager', 'mcpClient', 'chromaMcpManager', 'dbManager']);
    });

    it('resolves on ERR_SERVER_NOT_RUNNING from server.close and still runs every remaining step (#3380)', async () => {
      const mockServer = {
        closeAllConnections: mock(() => {}),
        close: mock((cb: (err?: Error) => void) => {
          cb(Object.assign(new Error('Server is not running.'), { code: 'ERR_SERVER_NOT_RUNNING' }));
        })
      } as unknown as http.Server;

      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };
      const mockMcpClient: CloseableClient = {
        close: mock(async () => {})
      };
      const mockDbManager: CloseableDatabase = {
        close: mock(async () => {})
      };
      const mockChromaMcpManager = {
        stop: mock(async () => {})
      };

      const supervisorStopSpy = spyOn(getSupervisor(), 'stop');

      try {
        const config: GracefulShutdownConfig = {
          server: mockServer,
          sessionManager: mockSessionManager,
          mcpClient: mockMcpClient,
          dbManager: mockDbManager,
          chromaMcpManager: mockChromaMcpManager
        };

        await expect(performGracefulShutdown(config)).resolves.toBeUndefined();

        expect(mockSessionManager.shutdownAll).toHaveBeenCalledTimes(1);
        expect(mockMcpClient.close).toHaveBeenCalledTimes(1);
        expect(mockChromaMcpManager.stop).toHaveBeenCalledTimes(1);
        expect(mockDbManager.close).toHaveBeenCalledTimes(1);
        expect(supervisorStopSpy).toHaveBeenCalledTimes(1);
      } finally {
        supervisorStopSpy.mockRestore();
      }
    }, 15000);

    it('still rejects when server.close reports any other error code', async () => {
      const mockServer = {
        closeAllConnections: mock(() => {}),
        close: mock((cb: (err?: Error) => void) => {
          cb(Object.assign(new Error('bad handle'), { code: 'EBADF' }));
        })
      } as unknown as http.Server;

      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };
      const mockDbManager: CloseableDatabase = {
        close: mock(async () => {})
      };

      const config: GracefulShutdownConfig = {
        server: mockServer,
        sessionManager: mockSessionManager,
        dbManager: mockDbManager
      };

      await expect(performGracefulShutdown(config)).rejects.toThrow('bad handle');

      expect(mockSessionManager.shutdownAll).not.toHaveBeenCalled();
      expect(mockDbManager.close).not.toHaveBeenCalled();
    });

    it('should handle shutdown when PID file does not exist', async () => {
      removePidFile();
      expect(existsSync(PID_FILE)).toBe(false);

      const mockSessionManager: ShutdownableService = {
        shutdownAll: mock(async () => {})
      };

      const config: GracefulShutdownConfig = {
        server: null,
        sessionManager: mockSessionManager
      };

      await expect(performGracefulShutdown(config)).resolves.toBeUndefined();
    });
  });
});
