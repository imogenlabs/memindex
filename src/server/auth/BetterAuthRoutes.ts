import type { Application } from 'express';
import type { Database } from 'bun:sqlite';
import type { RouteHandler } from '../../services/server/Server.js';
import { logger } from '../../utils/logger.js';

type NodeHandler = ReturnType<typeof import('better-auth/node').toNodeHandler>;

const cachedHandlers = new WeakMap<Database, Promise<NodeHandler>>();

async function buildBetterAuthHandler(database: Database): Promise<NodeHandler> {
  const [{ toNodeHandler }, { createAuth }, { getMigrations }] = await Promise.all([
    import('better-auth/node'),
    import('./auth.js'),
    import('better-auth/db/migration'),
  ]);
  const auth = createAuth(database);
  // Fresh installations have no auth tables. Finish their additive schema
  // initialization before serving requests that depend on those tables.
  const { runMigrations } = await getMigrations(auth.options);
  await runMigrations();
  return toNodeHandler(auth);
}

function getBetterAuthHandler(database: Database): Promise<NodeHandler> {
  const cachedHandler = cachedHandlers.get(database);
  if (cachedHandler) {
    return cachedHandler;
  }

  const pending = buildBetterAuthHandler(database);
  cachedHandlers.set(database, pending);
  // Share initialization between requests, but allow a transient failure to
  // recover on the next request instead of caching a rejected promise.
  pending.catch(() => {
    if (cachedHandlers.get(database) === pending) cachedHandlers.delete(database);
  });
  return pending;
}

export class BetterAuthRoutes implements RouteHandler {
  constructor(private readonly getDatabase: () => Database) {}

  setupRoutes(app: Application): void {
    app.all('/api/auth/*splat', async (req, res, next) => {
      try {
        const handler = await getBetterAuthHandler(this.getDatabase());
        await handler(req, res);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('HTTP', 'better-auth handler failed', { path: req.path }, err);
        next(error);
      }
    });
  }
}
