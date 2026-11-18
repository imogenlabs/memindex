import { isAbsolute } from 'path';
import { pathToFileURL } from 'url';
import type { RouteHandler } from '../services/server/Server.js';
import type { PostgresPool } from '../storage/postgres/pool.js';
import type { SeatLimitLookup } from '../storage/postgres/members.js';
import type { GenerationLedger } from './generation/ledger.js';
import type { MembersPolicy } from './routes/v1/ServerV1MembersRoutes.js';

export type { SeatLimitLookup, GenerationLedger, MembersPolicy };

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
  /** Routes mounted before the server's CORS guard; they do their own cross-origin handling. */
  earlyRoutes?(context: ServerExtensionContext): RouteHandler[];
  preBodyParserRoutes?(context: ServerExtensionContext): RouteHandler[];
  routes?(context: ServerExtensionContext): RouteHandler[];
  /** How many seats a team may fill; null means no limit. The lowest answer wins. */
  seatLimit?(context: ServerExtensionContext): SeatLimitLookup;
  /** How invitations are accepted and ownership changes through the members API; the first extension that gives one wins. */
  membersPolicy?(context: ServerExtensionContext): MembersPolicy | null;
  /** Counts what generation costs and the notes it writes. Read by the generation worker, so it must not need the HTTP server. */
  generationLedger?(context: ServerExtensionContext): GenerationLedger;
  startBackground?(context: ServerExtensionContext): RunningExtension | void | Promise<RunningExtension | void>;
}

export function combineSeatLimits(lookups: SeatLimitLookup[]): SeatLimitLookup | undefined {
  if (lookups.length === 0) return undefined;
  return async (client, teamId) => {
    const limits = (await Promise.all(lookups.map(l => l(client, teamId)))).filter((n): n is number => n !== null);
    return limits.length === 0 ? null : Math.min(...limits);
  };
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
