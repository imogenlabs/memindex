import { afterEach, describe, expect, it } from 'bun:test';
import { join } from 'path';
import { CLAUDE_CONFIG_DIR } from '../../../src/shared/paths.js';
import {
  sessionInitHandler,
  setSessionInitDependenciesForTesting,
} from '../../../src/cli/handlers/session-init.js';

const PLUGINS_DIR_NAME = 'plugins';
const PLUGIN_CACHE_DIR_NAME = 'cache';
const MEMINDEX_PLUGIN_OWNER = 'memindex';
const MEMINDEX_PLUGIN_NAME = 'memindex';
const PLUGIN_VERSION_DIR_NAME = '13.12.4';

describe('sessionInitHandler plugin cache self-capture guard', () => {
  afterEach(() => {
    setSessionInitDependenciesForTesting();
  });

  it('skips session init when the SDK hook cwd is inside the installed plugin cache', async () => {
    const workerCalls: Array<{ apiPath: string; method: string; body: unknown }> = [];
    setSessionInitDependenciesForTesting({
      executeWithWorkerFallback: async (apiPath, method, body) => {
        workerCalls.push({ apiPath, method, body });
        return { sessionDbId: 42, promptNumber: 1 };
      },
    });

    const cwd = join(
      CLAUDE_CONFIG_DIR,
      PLUGINS_DIR_NAME,
      PLUGIN_CACHE_DIR_NAME,
      MEMINDEX_PLUGIN_OWNER,
      MEMINDEX_PLUGIN_NAME,
      PLUGIN_VERSION_DIR_NAME,
    );
    const savedInternal = process.env.MEMINDEX_INTERNAL;
    delete process.env.MEMINDEX_INTERNAL;
    try {
      const result = await sessionInitHandler.execute({
        sessionId: 'observer-sdk-session',
        cwd,
        platform: 'claude-code',
        prompt: 'observer prompt',
      });

      expect(result.continue).toBe(true);
      expect(result.suppressOutput).toBe(true);
      expect(workerCalls).toEqual([]);
    } finally {
      if (savedInternal === undefined) {
        delete process.env.MEMINDEX_INTERNAL;
      } else {
        process.env.MEMINDEX_INTERNAL = savedInternal;
      }
    }
  });
});
