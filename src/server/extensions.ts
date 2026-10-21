import { isAbsolute } from 'path';
import { pathToFileURL } from 'url';
import type { RouteHandler } from '../services/server/Server.js';
import type { PostgresPool } from '../storage/postgres/pool.js';

export interface ServerExtensionContext {
  pool: PostgresPool;
  env: NodeJS.ProcessEnv;
  now: () => Date;
}

export interface RunningExtension {
  stop(): void | Promise<void>;
}

export interface ServerExtension {
  name: string;
  migrate?(context: ServerExtensionContext): Promise<void>;
  preBodyParserRoutes?(context: ServerExtensionContext): RouteHandler[];
  routes?(context: ServerExtensionContext): RouteHandler[];
  startBackground?(context: ServerExtensionContext): RunningExtension | void | Promise<RunningExtension | void>;
}

function isServerExtension(value: unknown): value is ServerExtension {
  return typeof value === 'object' && value !== null && typeof (value as ServerExtension).name === 'string';
}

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
