import { existsSync, readFileSync } from 'fs';
import { createHash } from 'crypto';
import { isAbsolute } from 'path';
import { pathToFileURL } from 'url';
import { logger } from '../../utils/logger.js';
import { ModeManager } from '../../services/domain/ModeManager.js';
import { getSharedPostgresPool, SERVER_POSTGRES_SCHEMA_VERSION } from '../../storage/postgres/index.js';
import { bootstrapServerPostgresSchema } from '../../storage/postgres/schema.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { getRedisQueueConfig } from '../queue/redis-config.js';
import { ActiveServerQueueManager } from './ActiveServerQueueManager.js';
import { ActiveServerGenerationWorkerManager } from './ActiveServerGenerationWorkerManager.js';
import { ClaudeObservationProvider, type ClaudeObservationProviderOptions } from '../generation/providers/ClaudeObservationProvider.js';
import { resolveObserverThinkingOption } from '../../sdk/hardened-options.js';
import { ServerClassifiedProviderError } from '../generation/providers/shared/error-classification.js';
import { GeminiObservationProvider } from '../generation/providers/GeminiObservationProvider.js';
import { OpenRouterObservationProvider } from '../generation/providers/OpenRouterObservationProvider.js';
import { parseOpenRouterExtraBody } from '../../shared/openrouter-extra-body.js';
import { buildServerGenerationPrompt } from '../generation/providers/shared/prompt-builder.js';
import type { ServerGenerationProvider } from '../generation/providers/shared/types.js';
import { ServerService } from './ServerService.js';
import { loadServerExtensions, type ServerExtension } from '../extensions.js';
import { combineGenerationLedgers, type GenerationLedger } from '../generation/ledger.js';
import {
  DisabledServerGenerationWorkerManager,
  DisabledServerQueueManager,
  type ServerAuthMode,
  type ServerBootstrapStatus,
  type ServerGenerationWorkerManager,
  type ServerQueueManager,
  type ServerServiceGraph,
} from './types.js';

export interface CreateServerServiceOptions {
  pool?: PostgresPool;
  authMode?: ServerAuthMode;
  bootstrapSchema?: boolean;
  queueManager?: ServerQueueManager;
  generationProvider?: ServerGenerationProvider;
  generationWorkerManager?: ServerGenerationWorkerManager;
  generationDisabled?: boolean;
  skipEnvValidation?: boolean;
  /** Used instead of the ones MEMINDEX_SERVER_EXTENSIONS names. */
  extensions?: ServerExtension[];
}

export interface ServerEnvValidationOptions {
  env?: NodeJS.ProcessEnv;
  isDocker?: boolean;
}

export interface ServerEnvValidationResult {
  isDocker: boolean;
  runtime: string;
  authMode: string;
  queueEngine: string;
  hasDatabaseUrl: boolean;
  hasRedisUrl: boolean;
}

export function detectDockerEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MEMINDEX_DOCKER === '1' || env.MEMINDEX_DOCKER === 'true') return true;
  try {
    if (existsSync('/.dockerenv')) return true;
  } catch {
  }
  return false;
}

export function validateServerEnv(
  options: ServerEnvValidationOptions = {},
): ServerEnvValidationResult {
  const env = options.env ?? process.env;
  const isDocker = options.isDocker ?? detectDockerEnvironment(env);
  const errors: string[] = [];

  const runtime = (env.MEMINDEX_RUNTIME ?? '').trim();
  if (!runtime) {
    if (isDocker) {
      logger.warn('SYSTEM', 'MEMINDEX_RUNTIME unset; server container assumes runtime=server');
    }
  } else if (runtime !== 'server' && runtime !== 'server-beta' && isDocker) {
    errors.push(
      `MEMINDEX_RUNTIME=${runtime} is invalid in Docker; the server image only runs MEMINDEX_RUNTIME=server (or legacy MEMINDEX_RUNTIME=server-beta).`,
    );
  }

  const authMode = (env.MEMINDEX_AUTH_MODE ?? 'api-key').trim();
  if (isDocker) {
    if (authMode === 'local-dev') {
      errors.push(
        'MEMINDEX_AUTH_MODE=local-dev is not allowed in Docker. Set MEMINDEX_AUTH_MODE=api-key and create a key with `memindex server api-key create`.',
      );
    }
    if (
      env.MEMINDEX_ALLOW_LOCAL_DEV_BYPASS === '1'
      || env.MEMINDEX_ALLOW_LOCAL_DEV_BYPASS === 'true'
    ) {
      errors.push(
        'MEMINDEX_ALLOW_LOCAL_DEV_BYPASS is not allowed in Docker. Loopback bypass cannot be enforced inside a container; remove the variable.',
      );
    }
  }

  const queueEngine = (env.MEMINDEX_QUEUE_ENGINE ?? '').trim().toLowerCase();
  if (isDocker) {
    if (!queueEngine) {
      errors.push('MEMINDEX_QUEUE_ENGINE is required in Docker; set it to "bullmq".');
    } else if (queueEngine !== 'bullmq') {
      errors.push(
        `MEMINDEX_QUEUE_ENGINE=${queueEngine} is not allowed in Docker. Only "bullmq" is supported (no in-process queues across container boundaries).`,
      );
    }
  }

  const hasDatabaseUrl = Boolean((env.MEMINDEX_SERVER_DATABASE_URL ?? '').trim());
  if (!hasDatabaseUrl) {
    errors.push('MEMINDEX_SERVER_DATABASE_URL is required to start the server (Postgres connection string).');
  }

  const hasRedisUrl = Boolean((env.MEMINDEX_REDIS_URL ?? '').trim());
  if (queueEngine === 'bullmq' && !hasRedisUrl) {
    errors.push('MEMINDEX_REDIS_URL is required when MEMINDEX_QUEUE_ENGINE=bullmq.');
  }

  if (errors.length > 0) {
    const message = [
      'server startup configuration is invalid:',
      ...errors.map(line => `  - ${line}`),
    ].join('\n');
    throw new Error(message);
  }

  return {
    isDocker,
    runtime: runtime || 'server',
    authMode,
    queueEngine: queueEngine || 'disabled',
    hasDatabaseUrl,
    hasRedisUrl,
  };
}

export function loadServerMode(): void {
  const modeManager = ModeManager.getInstance();
  modeManager.loadMode('code');
  modeManager.getActiveMode();
  logger.info('SYSTEM', 'Server mode loaded', { mode: 'code' });
}

export async function createServerService(
  options: CreateServerServiceOptions = {},
): Promise<ServerService> {
  if (!options.skipEnvValidation) {
    validateServerEnv();
  }
  loadServerMode();
  const pool = options.pool ?? getSharedPostgresPool({ requireDatabaseUrl: true });
  const bootstrap = await initializePostgres(pool, options.bootstrapSchema ?? true);
  const queueManager = options.queueManager ?? buildQueueManager();
  // Before the worker is built: it counts what generation costs through the extensions.
  const extensions = options.extensions ?? await loadServerExtensions();
  const ledger = combineGenerationLedgers(extensions.flatMap(e => e.generationLedger
    ? [e.generationLedger({ pool, env: process.env, now: () => new Date() })]
    : []));
  const generationDisabled = options.generationDisabled
    ?? (process.env.MEMINDEX_GENERATION_DISABLED === '1'
      || process.env.MEMINDEX_GENERATION_DISABLED === 'true');
  const generationWorkerManager = options.generationWorkerManager
    ?? (generationDisabled
      ? new DisabledServerGenerationWorkerManager(
          'MEMINDEX_GENERATION_DISABLED is set; this server runs HTTP only. A separate `memindex server worker start` process consumes the BullMQ queues.',
        )
      : await buildGenerationWorkerManager(pool, queueManager, options.generationProvider, ledger));
  const graph: ServerServiceGraph = {
    runtime: 'server-beta',
    postgres: {
      pool,
      bootstrap,
    },
    authMode: options.authMode ?? parseAuthMode(process.env.MEMINDEX_AUTH_MODE),
    queueManager,
    generationWorkerManager,
  };

  if (generationWorkerManager instanceof ActiveServerGenerationWorkerManager) {
    generationWorkerManager.start();
  }

  return new ServerService({ graph, extensions });
}

async function buildGenerationWorkerManager(
  pool: PostgresPool,
  queueManager: ServerQueueManager,
  injectedProvider?: ServerGenerationProvider,
  ledger?: GenerationLedger,
): Promise<ServerGenerationWorkerManager> {
  if (!(queueManager instanceof ActiveServerQueueManager)) {
    return new DisabledServerGenerationWorkerManager(
      'queue manager is disabled; set MEMINDEX_QUEUE_ENGINE=bullmq to enable provider generation.',
    );
  }
  const provider = injectedProvider ?? await buildServerGenerationProviderFromEnv() ?? undefined;
  if (!provider) {
    logger.warn('SYSTEM', 'no server generation provider configured; only the reindex lane will run. Set MEMINDEX_SERVER_PROVIDER and the matching API key to enable generation.');
  }
  return new ActiveServerGenerationWorkerManager({
    pool,
    queueManager,
    provider,
    ledger,
  });
}

async function buildServerGenerationProviderFromEnv(): Promise<ServerGenerationProvider | null> {
  const provider = (process.env.MEMINDEX_SERVER_PROVIDER ?? '').trim().toLowerCase();
  if (!provider) return null;
  try {
    return await instantiateServerGenerationProvider(provider);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'server: failed to construct generation provider from env; generation disabled', { provider }, err);
    return null;
  }
}

export function resolveServerMaxOutputTokens(): number | undefined {
  const raw = process.env.MEMINDEX_SERVER_MAX_OUTPUT_TOKENS;
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    logger.warn('SYSTEM', 'server: ignoring invalid MEMINDEX_SERVER_MAX_OUTPUT_TOKENS', { value: raw });
    return undefined;
  }
  return parsed;
}

export const CUSTOM_PROVIDER_HELPERS_API_VERSION = 1;

export interface CustomServerGenerationProviderHelpers {
  apiVersion: number;
  buildServerGenerationPrompt: typeof buildServerGenerationPrompt;
  ClaudeObservationProvider: typeof ClaudeObservationProvider;
  ServerClassifiedProviderError: typeof ServerClassifiedProviderError;
  maxOutputTokens: number | undefined;
}

type CustomServerGenerationProviderFactory = (
  helpers: CustomServerGenerationProviderHelpers,
) => ServerGenerationProvider;

export async function loadCustomServerGenerationProvider(): Promise<ServerGenerationProvider | null> {
  const modulePath = (process.env.MEMINDEX_CUSTOM_PROVIDER_MODULE ?? '').trim();
  if (!modulePath) {
    logger.warn('SYSTEM', 'server: MEMINDEX_SERVER_PROVIDER=custom requires MEMINDEX_CUSTOM_PROVIDER_MODULE');
    return null;
  }
  if (!isAbsolute(modulePath)) {
    logger.warn('SYSTEM', 'server: MEMINDEX_CUSTOM_PROVIDER_MODULE must be an absolute path; generation disabled', { modulePath });
    return null;
  }
  const moduleSha256 = createHash('sha256').update(readFileSync(modulePath)).digest('hex');
  logger.info('SYSTEM', 'server: loading custom generation provider module', { modulePath, sha256: moduleSha256 });
  const mod = (await import(pathToFileURL(modulePath).href)) as Record<string, unknown>;
  const defaultExport = mod.default as Record<string, unknown> | (() => unknown) | undefined;
  const factory = (
    typeof mod.createProvider === 'function' ? mod.createProvider
    : typeof defaultExport === 'function' ? defaultExport
    : typeof defaultExport === 'object' && defaultExport !== null && typeof defaultExport.createProvider === 'function'
      ? defaultExport.createProvider
      : null
  ) as CustomServerGenerationProviderFactory | null;
  if (!factory) {
    logger.warn('SYSTEM', 'server: MEMINDEX_CUSTOM_PROVIDER_MODULE does not export a createProvider(helpers) factory', { modulePath });
    return null;
  }
  return factory({
    apiVersion: CUSTOM_PROVIDER_HELPERS_API_VERSION,
    buildServerGenerationPrompt,
    ClaudeObservationProvider,
    ServerClassifiedProviderError,
    maxOutputTokens: resolveServerMaxOutputTokens(),
  });
}

export async function instantiateServerGenerationProvider(provider: string): Promise<ServerGenerationProvider | null> {
  if (provider === 'claude' || provider === 'anthropic') {
    const apiKey = process.env.ANTHROPIC_API_KEY ?? process.env.MEMINDEX_ANTHROPIC_API_KEY ?? '';
    if (!apiKey) return null;
    const opts: ClaudeObservationProviderOptions = {
      apiKey,
      thinking: resolveObserverThinkingOption(process.env.MEMINDEX_OBSERVER_THINKING),
    };
    if (process.env.MEMINDEX_SERVER_MODEL) opts.model = process.env.MEMINDEX_SERVER_MODEL;
    const maxOutputTokens = resolveServerMaxOutputTokens();
    if (maxOutputTokens !== undefined) opts.maxOutputTokens = maxOutputTokens;
    return new ClaudeObservationProvider(opts);
  }
  if (provider === 'gemini') {
    const configuredKey = process.env.GEMINI_API_KEY ?? process.env.MEMINDEX_GEMINI_API_KEY ?? '';
    const apiKey = configuredKey;
    if (!apiKey) return null;
    const opts: { apiKey: string; model?: string; maxOutputTokens?: number } = { apiKey };
    if (process.env.MEMINDEX_SERVER_MODEL) opts.model = process.env.MEMINDEX_SERVER_MODEL;
    const maxOutputTokens = resolveServerMaxOutputTokens();
    if (maxOutputTokens !== undefined) opts.maxOutputTokens = maxOutputTokens;
    return new GeminiObservationProvider(opts);
  }
  if (provider === 'openrouter') {
    const configuredKey = process.env.OPENROUTER_API_KEY ?? process.env.MEMINDEX_OPENROUTER_API_KEY ?? '';
    const baseUrl = process.env.MEMINDEX_OPENROUTER_BASE_URL ?? process.env.OPENROUTER_BASE_URL;
    const apiKey = configuredKey;
    if (!apiKey) return null;
    const opts: { apiKey: string; model?: string; baseUrl?: string; maxOutputTokens?: number; extraBody?: Record<string, unknown> } = { apiKey };
    if (process.env.MEMINDEX_SERVER_MODEL) opts.model = process.env.MEMINDEX_SERVER_MODEL;
    if (baseUrl) opts.baseUrl = baseUrl;
    const maxOutputTokens = resolveServerMaxOutputTokens();
    if (maxOutputTokens !== undefined) opts.maxOutputTokens = maxOutputTokens;
    const { extraBody, warning } = parseOpenRouterExtraBody(process.env.MEMINDEX_OPENROUTER_EXTRA_BODY);
    if (warning) logger.warn('SYSTEM', `server: ${warning}`);
    if (extraBody) opts.extraBody = extraBody;
    return new OpenRouterObservationProvider(opts);
  }
  if (provider === 'custom') {
    return loadCustomServerGenerationProvider();
  }
  return null;
}

function buildQueueManager(): ServerQueueManager {
  const config = getRedisQueueConfig();
  if (config.engine !== 'bullmq') {
    return new DisabledServerQueueManager(
      `Queue engine is "${config.engine}"; set MEMINDEX_QUEUE_ENGINE=bullmq to activate the server queue manager.`,
    );
  }
  return new ActiveServerQueueManager(config);
}

async function initializePostgres(pool: PostgresPool, bootstrapSchema: boolean): Promise<ServerBootstrapStatus> {
  if (!bootstrapSchema) {
    return { initialized: false, schemaVersion: null, appliedAt: null };
  }

  await bootstrapServerPostgresSchema(pool);
  const result = await pool.query(
    `
      SELECT version, applied_at
      FROM server_beta_schema_migrations
      WHERE version = $1
    `,
    [SERVER_POSTGRES_SCHEMA_VERSION],
  );
  const row = result.rows[0] as { version?: number; applied_at?: Date | string } | undefined;

  return {
    initialized: row?.version === SERVER_POSTGRES_SCHEMA_VERSION,
    schemaVersion: typeof row?.version === 'number' ? row.version : null,
    appliedAt: row?.applied_at ? new Date(row.applied_at).toISOString() : null,
  };
}

function parseAuthMode(value: string | undefined): ServerAuthMode {
  if (value === 'local-dev' || value === 'disabled') {
    return value;
  }
  return 'api-key';
}
