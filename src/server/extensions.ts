// SPDX-License-Identifier: Apache-2.0

import { isAbsolute } from 'path';
import { pathToFileURL } from 'url';
import type { RouteHandler } from '../services/server/Server.js';
import type { PostgresPool } from '../storage/postgres/pool.js';

/** What the server hands an extension. */
export interface ServerExtensionContext {
  pool: PostgresPool;
  env: NodeJS.ProcessEnv;
  now: () => Date;
}

export interface RunningExtension {
  stop(): void | Promise<void>;
}

/**
 * A way to add your own routes, tables and background work to the server
 * without changing its code. Pass a list to `new ServerService({ extensions })`,
 * or name modules in MEMINDEX_SERVER_EXTENSIONS (see docs/server.md).
 */
export interface ServerExtension {
  name: string;
  /**
   * Runs once on start, after the server's own tables exist and before it
   * listens. Must be safe to run on every start (CREATE ... IF NOT EXISTS).
   */
  migrate?(context: ServerExtensionContext): Promise<void>;
  /**
   * Routes mounted BEFORE the JSON body parser, for a route that needs the
   * raw request bytes (a signed webhook).
   */
  preBodyParserRoutes?(context: ServerExtensionContext): RouteHandler[];
  /** Routes mounted with the server's own, after its API-key auth is set up. */
  routes?(context: ServerExtensionContext): RouteHandler[];
  /** Called after the server is listening. Return a handle to stop on shutdown. */
  startBackground?(context: ServerExtensionContext): RunningExtension | void | Promise<RunningExtension | void>;
}

function isServerExtension(value: unknown): value is ServerExtension {
  return typeof value === 'object' && value !== null && typeof (value as ServerExtension).name === 'string';
}

/**
 * Loads the modules named in MEMINDEX_SERVER_EXTENSIONS (comma-separated
 * absolute paths). Each module's default export, or `extension` export, is a
 * ServerExtension or a function returning one. A path that cannot be loaded
 * stops the server: running without a module you asked for would be silent.
 */
export async function loadServerExtensions(env: NodeJS.ProcessEnv = process.env): Promise<ServerExtension[]> {
  const paths = (env.MEMINDEX_SERVER_EXTENSIONS ?? '').split(',').map(p => p.trim()).filter(Boolean);
  const loaded: ServerExtension[] = [];
  for (const modulePath of paths) {
    if (!isAbsolute(modulePath)) {
      throw new Error(`MEMINDEX_SERVER_EXTENSIONS entries must be absolute paths; got "${modulePath}"`);
    }
    const mod = (await import(pathToFileURL(modulePath).href)) as Record<string, unknown>;
    const candidate = mod.extension ?? mod.default;
    const extension = typeof candidate === 'function' ? await (candidate as () => unknown)() : candidate;
    if (!isServerExtension(extension)) {
      throw new Error(`${modulePath} does not export a server extension (an object with a name)`);
    }
    loaded.push(extension);
  }
  return loaded;
}
