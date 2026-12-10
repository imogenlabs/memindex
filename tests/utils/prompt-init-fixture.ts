// SPDX-License-Identifier: Apache-2.0

import express from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { ingestObservation, ingestSummarize, setIngestContext } from '../../src/services/worker/http/shared.js';

export async function createPromptInitFixture(contentSessionId: string) {
  const store = new SessionStore(':memory:', { syncOpsEnabled: false });
  const dbManager = {
    getSessionStore: () => store,
    getSessionById: (id: number) => store.getSessionById(id),
    getCloudSync: () => undefined,
    getChromaSync: () => undefined,
  };
  const manager = new SessionManager(dbManager as any);
  const broadcaster = {
    broadcastNewPrompt() {},
    broadcastSessionStarted() {},
    broadcastObservationQueued() {},
    broadcastSummarizeQueued() {},
  };
  const routes = new SessionRoutes(manager, dbManager as any, {} as any, {} as any,
    {} as any, broadcaster as any, {} as any, {} as any);
  routes.ensureGeneratorRunning = async () => {};
  const deps = {
    sessionManager: manager,
    dbManager: dbManager as any,
    eventBroadcaster: broadcaster as any,
    ensureGeneratorRunning: async () => {},
  };
  setIngestContext(deps);
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  return {
    store,
    async init(overrides: Record<string, unknown>) {
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentSessionId, project: 'fixture', platformSource: 'hermes', ...overrides }),
      });
      if (!response.ok) throw new Error(`Init failed: ${response.status} ${await response.text()}`);
      return await response.json() as any;
    },
    observe: (toolUseId: string, enqueuedAtEpochMs?: number) => ingestObservation({
      contentSessionId, platformSource: 'hermes', toolName: 'Read',
      toolInput: { file_path: 'public.txt' }, toolResponse: 'public response',
      cwd: process.cwd(), toolUseId, enqueuedAtEpochMs,
    }),
    summarize: (enqueuedAtEpochMs: number) => ingestSummarize({
      contentSessionId, platformSource: 'hermes', lastAssistantMessage: 'public reply',
      enqueuedAtEpochMs,
    }, deps),
    async close() {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      store.close();
    },
  };
}
