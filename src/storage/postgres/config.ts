import { logger } from '../../utils/logger.js';

export interface PostgresConfig {
  connectionString: string;
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  statementTimeoutMillis: number;
  ssl: boolean | { rejectUnauthorized: boolean };
}

export interface ParsePostgresConfigOptions {
  env?: NodeJS.ProcessEnv;
  requireDatabaseUrl?: boolean;
}

const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;

export function getPostgresDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.MEMINDEX_SERVER_DATABASE_URL || null;
}

export function parsePostgresConfig(options: ParsePostgresConfigOptions = {}): PostgresConfig | null {
  const env = options.env ?? process.env;
  const connectionString = getPostgresDatabaseUrl(env);
  if (!connectionString) {
    if (options.requireDatabaseUrl) {
      throw new Error('Postgres requires MEMINDEX_SERVER_DATABASE_URL');
    }
    return null;
  }

  const sslMode = parseSslMode(connectionString, env);
  const ssl = sslMode ? sslForMode(sslMode) : false;
  return {
    connectionString: sslMode && isRecognizedSslMode(sslMode)
      ? connectionStringWithSslOverride(connectionString, ssl)
      : connectionString,
    max: parsePositiveInt(env.MEMINDEX_POSTGRES_POOL_MAX, DEFAULT_POOL_MAX),
    idleTimeoutMillis: parsePositiveInt(env.MEMINDEX_POSTGRES_IDLE_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS),
    connectionTimeoutMillis: parsePositiveInt(env.MEMINDEX_POSTGRES_CONNECTION_TIMEOUT_MS, DEFAULT_CONNECTION_TIMEOUT_MS),
    statementTimeoutMillis: parsePositiveInt(env.MEMINDEX_POSTGRES_STATEMENT_TIMEOUT_MS, DEFAULT_STATEMENT_TIMEOUT_MS),
    ssl,
  };
}

function connectionStringWithSslOverride(connectionString: string, ssl: PostgresConfig['ssl']): string {
  if (connectionString.startsWith('/')) return connectionString;
  // Preserve authorities accepted by pg, including hostless socket URLs.
  const fragmentAt = connectionString.indexOf('#');
  const beforeFragment = fragmentAt < 0 ? connectionString : connectionString.slice(0, fragmentAt);
  const fragment = fragmentAt < 0 ? '' : connectionString.slice(fragmentAt);
  const queryAt = beforeFragment.indexOf('?');
  const base = queryAt < 0 ? beforeFragment : beforeFragment.slice(0, queryAt);
  const params = new URLSearchParams(queryAt < 0 ? '' : beforeFragment.slice(queryAt + 1));
  params.set('sslmode', ssl === false ? 'disable'
    : typeof ssl === 'object' && !ssl.rejectUnauthorized ? 'no-verify' : 'verify-full');
  params.delete('ssl');
  params.delete('uselibpqcompat');
  return `${base}?${params.toString()}${fragment}`;
}

const SSL_MODES = new Set(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']);

export function isRecognizedSslMode(mode: string): boolean {
  return SSL_MODES.has(mode.trim().toLowerCase());
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) return fallback;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseSslMode(connectionString: string, env: NodeJS.ProcessEnv): string | undefined {
  if (env.MEMINDEX_POSTGRES_SSL) return env.MEMINDEX_POSTGRES_SSL.trim().toLowerCase();
  if (connectionString.startsWith('/')) return env.PGSSLMODE?.trim().toLowerCase();
  let urlMode: string | null;
  try {
    let url: URL;
    try {
      url = new URL(connectionString, 'postgres://base');
    } catch {
      // Match pg's support for a user with an empty (socket) authority.
      url = new URL(connectionString.replace('@/', '@___DUMMY___/'), 'postgres://base');
    }
    urlMode = url.searchParams.get('sslmode');
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('DB', 'Failed to parse Postgres connection string for sslmode, defaulting SSL off', {}, err);
    return undefined;
  }

  return (urlMode ?? env.PGSSLMODE)?.trim().toLowerCase();
}

function sslForMode(mode: string): PostgresConfig['ssl'] {
  switch (mode) {
    case 'disable': return false;
    case 'allow':
    case 'prefer':
    case 'require': return { rejectUnauthorized: false };
    case 'verify-ca':
    case 'verify-full': return { rejectUnauthorized: true };
    default:
      logger.warn('DB', `Unrecognized Postgres sslmode "${mode}"; valid modes are disable, allow, prefer, require, verify-ca, verify-full`);
      return false;
  }
}
