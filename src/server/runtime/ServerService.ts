import '../../shared/env-compat.js';

import type { Application } from 'express';
import { spawn } from 'child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import net from 'net';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';
import { Server, type RouteHandler, type ServerRouteEntry } from '../../services/server/Server.js';
import { paths } from '../../shared/paths.js';
import { userServerPort } from '../../shared/worker-isolation.js';
import { logger } from '../../utils/logger.js';
import { holdProcessOpen } from './hold-process-open.js';
import type { PostgresPool, PostgresPoolClient } from '../../storage/postgres/pool.js';
import {
  captureProcessStartToken,
  isPidAlive,
  verifyPidFileOwnership,
  type PidInfo,
} from '../../supervisor/process-registry.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { killProcessTree } from '../../shared/kill-process-tree.js';
import { ServerV1PostgresRoutes } from '../routes/v1/ServerV1PostgresRoutes.js';
import { ServerV1MembersRoutes } from '../routes/v1/ServerV1MembersRoutes.js';
import { SessionsObservationsAdapter } from '../compat/SessionsObservationsAdapter.js';
import { SessionsSummarizeAdapter } from '../compat/SessionsSummarizeAdapter.js';
import { ActiveServerQueueManager } from './ActiveServerQueueManager.js';
import { ServerViewerRoutes } from './ServerViewerRoutes.js';
import { BUN_NO_AUTO_INSTALL_FLAG } from '../../shared/bun-auto-install.js';
import type { ServerServiceGraph, ServerQueueLaneMetric } from './types.js';
import { combineGenerationLedgers } from '../generation/ledger.js';
import { combineSeatLimits, type RunningExtension, type ServerExtension, type ServerExtensionContext } from '../extensions.js';
import { ObservationEmbeddingLoop } from '../embeddings/observation-embedding-loop.js';

const SERVER_RUNTIME = 'server-beta';
const DEFAULT_SERVER_HOST = '127.0.0.1';

const SERVER_STOP_EXIT_TIMEOUT_MS = 15_000;

export interface ServerServiceOptions {
  graph: ServerServiceGraph;
  host?: string;
  port?: number;
  persistRuntimeState?: boolean;
  extensions?: ServerExtension[];
  env?: NodeJS.ProcessEnv;
}

export interface ServerRuntimeState {
  runtime: typeof SERVER_RUNTIME;
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  bootstrap: ServerServiceGraph['postgres']['bootstrap'];
  boundaries: {
    queueManager: ReturnType<ServerServiceGraph['queueManager']['getHealth']>;
    generationWorkerManager: ReturnType<ServerServiceGraph['generationWorkerManager']['getHealth']>;
  };
}

class ServerRuntimeInfoRoutes implements RouteHandler {
  constructor(private readonly graph: ServerServiceGraph) {}

  setupRoutes(app: Application): void {
    app.get('/healthz', (_req, res) => {
      res.json({ status: 'ok', runtime: SERVER_RUNTIME });
    });

    app.get('/v1/info', async (_req, res) => {
      const queueLanes = await collectQueueLaneMetrics(this.graph);
      res.json({
        name: 'memindex-server',
        runtime: SERVER_RUNTIME,
        postgres: {
          initialized: this.graph.postgres.bootstrap.initialized,
        },
        boundaries: {
          queueManager: { status: this.graph.queueManager.getHealth().status },
          generationWorkerManager: { status: this.graph.generationWorkerManager.getHealth().status },
        },
        queueLanes: queueLanes.map(({ kind, name, waiting, active, completed, failed, delayed, stalled, unavailable }) => ({
          kind, name, waiting, active, completed, failed, delayed, stalled, unavailable,
        })),
      });
    });
  }
}

async function collectQueueLaneMetrics(
  graph: ServerServiceGraph,
): Promise<ServerQueueLaneMetric[]> {
  const manager = graph.queueManager;
  if (!(manager instanceof ActiveServerQueueManager)) {
    return [];
  }
  try {
    return await manager.getLaneMetrics();
  } catch {
    return [];
  }
}

export class ServerService {
  private readonly graph: ServerServiceGraph;
  private readonly host: string;
  private readonly requestedPort: number;
  private boundPort: number | null = null;
  private readonly persistRuntimeState: boolean;
  private readonly extensions: ServerExtension[];
  private readonly env: NodeJS.ProcessEnv;
  private runningExtensions: RunningExtension[] = [];
  private server: Server | null = null;
  private stopping = false;
  private embeddingLoop: ObservationEmbeddingLoop | null = null;

  constructor(options: ServerServiceOptions) {
    this.graph = options.graph;
    this.host = options.host ?? process.env.MEMINDEX_SERVER_HOST ?? DEFAULT_SERVER_HOST;
    this.requestedPort = options.port ?? getServerPort();
    this.persistRuntimeState = options.persistRuntimeState ?? true;
    this.extensions = options.extensions ?? [];
    this.env = options.env ?? process.env;
  }

  async start(): Promise<void> {
    if (this.server) {
      return;
    }

    const extensionContext: ServerExtensionContext = {
      pool: this.graph.postgres.pool,
      env: this.env,
      now: () => new Date(),
    };
    for (const extension of this.extensions) {
      await extension.migrate?.(extensionContext);
    }

    const server = new Server({
      earlyRoutes: this.extensions.flatMap(e => e.earlyRoutes?.(extensionContext) ?? []),
      preBodyParserRoutes: this.extensions.flatMap(e => e.preBodyParserRoutes?.(extensionContext) ?? []),
      securityHeaders: true,
      strictAdminGuard: true,
      getInitializationComplete: () => this.graph.postgres.bootstrap.initialized,
      getMcpReady: () => true,
      onShutdown: () => this.stop(),
      onRestart: async () => {
        await this.stop();
        await this.start();
      },
      workerPath: '',
      runtime: SERVER_RUNTIME,
      getAiStatus: () => ({
        provider: 'disabled',
        authMethod: this.graph.authMode,
        lastInteraction: null,
      }),
      getQueueHealth: async () => {
        const health = this.graph.queueManager.getHealth();
        const details = (health.details ?? {}) as Record<string, unknown>;
        if (health.status !== 'active' || details.engine !== 'bullmq') {
          return null;
        }
        const lanes = await collectQueueLaneMetrics(this.graph);
        return {
          engine: 'bullmq' as const,
          redis: {
            status: 'ok' as const,
            mode: String(details.mode ?? 'unknown'),
            host: String(details.host ?? '127.0.0.1'),
            port: typeof details.port === 'number' ? details.port : 6379,
            prefix: String(details.prefix ?? 'memindex'),
          },
          lanes: lanes.map(lane => ({
            kind: lane.kind,
            name: lane.name,
            waiting: lane.waiting,
            active: lane.active,
            completed: lane.completed,
            failed: lane.failed,
            delayed: lane.delayed,
            stalled: lane.stalled,
            unavailable: lane.unavailable,
            ...(lane.unavailableReason ? { unavailableReason: lane.unavailableReason } : {}),
          })),
        };
      },
    });
    server.registerRoutes(new ServerRuntimeInfoRoutes(this.graph));
    const v1Routes = new ServerV1PostgresRoutes({
      pool: this.graph.postgres.pool,
      queueManager: this.graph.queueManager,
      authMode: this.graph.authMode === 'disabled' ? 'api-key' : this.graph.authMode,
      env: this.env,
      ledger: combineGenerationLedgers(this.extensions.flatMap(e => e.generationLedger ? [e.generationLedger(extensionContext)] : [])),
    });
    server.registerRoutes(v1Routes);
    server.registerRoutes(new ServerV1MembersRoutes({
      pool: this.graph.postgres.pool,
      authMode: this.graph.authMode === 'disabled' ? 'api-key' : this.graph.authMode,
      seatLimit: combineSeatLimits(this.extensions.flatMap(e => e.seatLimit ? [e.seatLimit(extensionContext)] : [])),
      membersPolicy: this.extensions.flatMap(e => e.membersPolicy?.(extensionContext) ?? [])[0],
    }));
    for (const handler of this.extensions.flatMap(e => e.routes?.(extensionContext) ?? [])) {
      server.registerRoutes(handler);
    }

    const compatAuthMode = this.graph.authMode === 'disabled' ? 'api-key' : this.graph.authMode;
    server.registerRoutes(new SessionsObservationsAdapter({
      pool: this.graph.postgres.pool,
      ingestEvents: v1Routes.getIngestEventsService(),
      authMode: compatAuthMode,
    }));
    server.registerRoutes(new SessionsSummarizeAdapter({
      pool: this.graph.postgres.pool,
      endSession: v1Routes.getEndSessionService(),
      authMode: compatAuthMode,
    }));

    server.registerRoutes(new ServerViewerRoutes({
      pool: this.graph.postgres.pool,
      authMode: this.graph.authMode === 'disabled' ? 'api-key' : this.graph.authMode,
    }));

    server.finalizeRoutes();

    await server.listen(this.requestedPort, this.host);
    this.server = server;
    try {
      for (const extension of this.extensions) {
        const running = await extension.startBackground?.(extensionContext);
        if (running) this.runningExtensions.push(running);
      }
    } catch (error) {
      await this.stopExtensions();
      await server.close().catch(() => {});
      this.server = null;
      throw error;
    }
    // Only where an embedder is installed (the hosted image): the model is then loaded once, here.
    if (this.env.MEMINDEX_EMBEDDER_DIR) {
      this.embeddingLoop = new ObservationEmbeddingLoop(this.graph.postgres.pool);
      this.embeddingLoop.start();
    }
    this.boundPort = resolveBoundPort(server) ?? this.requestedPort;
    if (this.persistRuntimeState) {
      writeServerState(this.runtimeState());
    }
    logger.info('SYSTEM', 'Server started', { host: this.host, port: this.boundPort, pid: process.pid });
  }

  async stop(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    const failures: unknown[] = [];
    const cleanup = async (close: () => Promise<void> | undefined): Promise<void> => {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    };
    try {
      await cleanup(() => this.embeddingLoop?.stop());
      this.embeddingLoop = null;
      await cleanup(() => this.stopExtensions());
      await cleanup(async () => {
        if (!this.server) return;
        try {
          await this.server.close();
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          if ((err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
            throw error;
          }
          logger.warn('SYSTEM', 'Server was already stopped when close was requested', {}, err);
        } finally {
          this.server = null;
        }
      });
      // All database owners must settle before storage closes, even when one
      // throws synchronously or rejects while another is still draining.
      const boundaries = await Promise.allSettled([
        () => this.graph.queueManager.close(),
        () => this.graph.generationWorkerManager.close(),
      ].map(close => Promise.resolve().then(close)));
      for (const result of boundaries) {
        if (result.status === 'rejected') failures.push(result.reason);
      }
      await cleanup(() => this.graph.postgres.pool.end());
      if (failures.length > 0) throw failures[0];
    } finally {
      if (this.persistRuntimeState) {
        removeServerState();
      }
      this.boundPort = null;
      this.stopping = false;
      logger.info('SYSTEM', 'Server stopped');
    }
  }

  private async stopExtensions(): Promise<void> {
    for (const running of this.runningExtensions.splice(0)) {
      try {
        await running.stop();
      } catch (error) {
        logger.warn('SYSTEM', 'An extension failed to stop', {}, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  getRuntimeState(): ServerRuntimeState {
    return this.runtimeState();
  }

  listRoutes(): ServerRouteEntry[] {
    return this.server?.listRoutes() ?? [];
  }

  private runtimeState(): ServerRuntimeState {
    return {
      runtime: SERVER_RUNTIME,
      pid: process.pid,
      port: this.boundPort ?? this.requestedPort,
      host: this.host,
      startedAt: new Date().toISOString(),
      bootstrap: this.graph.postgres.bootstrap,
      boundaries: {
        queueManager: this.graph.queueManager.getHealth(),
        generationWorkerManager: this.graph.generationWorkerManager.getHealth(),
      },
    };
  }
}

function resolveBoundPort(server: Server): number | null {
  const address = server.getHttpServer()?.address();
  return address && typeof address !== 'string' ? address.port : null;
}

export function startCommandWantsDaemon(startArgs: string[]): boolean {
  return startArgs.some(flag => flag === '--daemon' || flag === '-d');
}

export async function runServerServiceCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const command = argv[0] ?? '--daemon';
  const port = getServerPort();
  const host = process.env.MEMINDEX_SERVER_HOST ?? DEFAULT_SERVER_HOST;

  if (command === 'worker') {
    const sub = (argv[1] ?? '--daemon').toLowerCase();
    if (sub === 'start' || sub === '--daemon' || sub === 'run') {
      await runServerGenerationWorker();
      return;
    }
    console.error('Usage: server-service worker start');
    process.exit(1);
  }

  if (command === 'server' && argv[1]?.toLowerCase() === 'api-key') {
    await runServerApiKeyCli(argv.slice(2));
    return;
  }

  if (command === 'server' && argv[1]?.toLowerCase() === 'keys') {
    await runServerApiKeyCli(['list', '--active', ...argv.slice(2)]);
    return;
  }
  if (command === 'server' && argv[1]?.toLowerCase() === 'jobs') {
    await runServerJobsCli(argv.slice(2));
    return;
  }

  switch (command) {
    case 'start': {
      const existing = readServerPidFile();
      if (verifyPidFileOwnership(existing)) {
        console.log(JSON.stringify({ status: 'ready', runtime: SERVER_RUNTIME, pid: existing.pid, port: existing.port }));
        return;
      }

      const wantsDaemon = startCommandWantsDaemon(argv.slice(1));
      if (wantsDaemon) {
        const daemonPid = spawnServerDaemon(port);
        if (daemonPid === undefined) {
          console.error('Failed to spawn server daemon.');
          process.exit(1);
        }
        console.log(JSON.stringify({ status: 'starting', runtime: SERVER_RUNTIME, pid: daemonPid, port }));
        return;
      }

      await runServerForeground(port, host);
      return;
    }

    case 'stop': {
      const existing = readServerPidFile();
      if (!verifyPidFileOwnership(existing)) {
        removeServerState();
        console.log('Server is not running');
        return;
      }
      if (process.platform === 'win32') {
        try {
          await killProcessTree(existing.pid);
        } catch (error) {
          console.error(
            `Failed to stop server (PID ${existing.pid}): ${error instanceof Error ? error.message : String(error)}`
          );
          console.error('The server may still be running — leaving its PID file in place.');
          process.exit(1);
        }
      } else {
        process.kill(existing.pid, 'SIGTERM');
      }

      await waitForPidExit(existing.pid, SERVER_STOP_EXIT_TIMEOUT_MS);
      if (isPidAlive(existing.pid)) {
        console.error(`Server PID ${existing.pid} did not exit; leaving its PID file in place.`);
        process.exit(1);
      }

      removeServerState();
      console.log('Server stopped');
      return;
    }

    case 'restart': {
      await runServerServiceCli(['stop']);
      await runServerServiceCli(['start', '--daemon']);
      return;
    }

    case 'status': {
      const state = readServerRuntimeState();
      const pidInfo = readServerPidFile();
      if (state && verifyPidFileOwnership(pidInfo)) {
        console.log('Server is running');
        console.log(`  PID: ${state.pid}`);
        console.log(`  Port: ${state.port}`);
        console.log(`  Runtime: ${state.runtime}`);
        console.log(`  Started: ${state.startedAt}`);
      } else {
        console.log('Server is not running');
      }
      return;
    }

    case '--daemon': {
      await runServerForeground(port, host);
      return;
    }

    default:
      console.error('Usage: server-service start [--daemon] | stop | restart | status');
      console.error('  start            run the server in the foreground (default; systemd Type=simple)');
      console.error('  start --daemon   detach and run as a background daemon');
      console.error('  stop             stop a running daemon');
      console.error('  restart          stop then start (daemon)');
      console.error('  status           print runtime status');
      console.error('  server api-key create|list|revoke|migrate-scopes   manage Postgres API keys');
      console.error('  server keys                                        alias for api-key list --active (no secrets)');
      console.error('  server jobs [list|inspect <id>]                    list/inspect generation jobs');
      process.exit(1);
  }
}

async function runServerForeground(port: number, host: string): Promise<void> {
  const existing = readServerPidFile();
  if (verifyPidFileOwnership(existing) || await isPortInUse(port, host)) {
    process.exit(0);
  }
  const { createServerService } = await import('./create-server-service.js');
  const service = await createServerService();
  const shutdown = async () => {
    await service.stop();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  await service.start();
}

export function assertServerRuntimeForCli(
  commandLabel: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const runtime = (env.MEMINDEX_RUNTIME ?? '').trim().toLowerCase();
  if (runtime && runtime !== 'server' && runtime !== 'server-beta') {
    throw new Error(
      `\`server ${commandLabel}\` is a server runtime command, but MEMINDEX_RUNTIME=${runtime}. ` +
        'Set MEMINDEX_RUNTIME=server (and MEMINDEX_SERVER_DATABASE_URL) to run server operations, ' +
        'or use the worker CLI (`worker-service ...`) for the worker runtime.',
    );
  }
  if (!(env.MEMINDEX_SERVER_DATABASE_URL ?? '').trim()) {
    throw new Error(
      `MEMINDEX_SERVER_DATABASE_URL is required for \`server ${commandLabel}\`. ` +
        'This command talks to the server Postgres backend; export the connection string before running it.',
    );
  }
}

export interface ServerApiKeyListRow {
  id: string;
  team_id: string | null;
  project_id: string | null;
  scopes: unknown;
  revoked_at: Date | null;
  expires_at: Date | null;
  last_used_at: Date | null;
  created_at: Date;
}

export async function listServerApiKeys(
  pool: PostgresPool | PostgresPoolClient,
  options: { active: boolean; teamId: string | null | undefined; limit: number; offset: number },
): Promise<{ rows: ServerApiKeyListRow[] }> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.active) {
    conditions.push('revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())');
  }
  if (options.teamId) {
    params.push(options.teamId);
    conditions.push(`team_id = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(options.limit, options.offset);
  return pool.query<ServerApiKeyListRow>(
    `SELECT id, team_id, project_id, scopes, revoked_at, expires_at, last_used_at, created_at
     FROM api_keys
     ${where}
     ORDER BY created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
}

export async function runServerApiKeyCli(argv: string[]): Promise<void> {
  const sub = argv[0]?.toLowerCase();
  const options = parseFlagArgs(argv.slice(1));

  try {
    assertServerRuntimeForCli('api-key');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  if (sub === 'migrate-scopes') {
    await migrateServerPostgresApiKeyScopes(argv.slice(1));
    return;
  }

  const { getSharedPostgresPool } = await import('../../storage/postgres/index.js');
  const { PostgresAuthRepository } = await import('../../storage/postgres/auth.js');
  const { randomBytes } = await import('crypto');
  const { hashApiKeyAsync, apiKeyPrefix } = await import('../auth/api-key-hash.js');
  const { ensureApiKeySchema } = await import('../../storage/postgres/schema.js');
  const pool = getSharedPostgresPool({ requireDatabaseUrl: true });
  const repo = new PostgresAuthRepository(pool);

  try {
    await ensureApiKeySchema(pool);
    if (sub === 'create') {
      const scopes = (options.scope ?? options.scopes ?? 'memories:read')
        .split(',')
        .map((scope: string) => scope.trim())
        .filter(Boolean);
      let teamId = options.team ?? null;
      let projectId = options.team ? options.project ?? null : null;
      if (!teamId) {
        const { bootstrapServerApiKey } = await import('../../services/hooks/server-bootstrap.js');
        const result = await bootstrapServerApiKey({ pool, closePool: false });
        teamId = result.teamId;
        projectId = options['team-wide'] ? null : result.projectId;
      }
      const rawKey = `mi_${randomBytes(24).toString('hex')}`;
      const keyHash = await hashApiKeyAsync(rawKey);
      const actorId = options.actor ?? 'system:server-cli';
      const role = options.role ?? 'owner';
      if (!['owner', 'admin', 'member', 'viewer'].includes(role)) {
        console.error('--role must be owner, admin, member or viewer');
        process.exit(1);
      }
      const { PostgresTeamsRepository } = await import('../../storage/postgres/teams.js');
      await new PostgresTeamsRepository(pool).ensureMember({
        teamId,
        userId: actorId,
        role: role as 'owner' | 'admin' | 'member' | 'viewer',
      });
      const created = await repo.createApiKeyWithPrefix({
        keyHash,
        keyPrefix: apiKeyPrefix(rawKey),
        teamId,
        projectId,
        scopes,
        actorId,
      });
      console.log(JSON.stringify({
        id: created.id,
        key: rawKey,
        name: options.name ?? 'server-api-key',
        teamId,
        projectId,
        actorId,
        scopes,
      }, null, 2));
      return;
    }

    if (sub === 'list') {
      const teamFilter = options.team ?? null;
      const limitArg = Number.parseInt(options.limit ?? '100', 10);
      const offsetArg = Number.parseInt(options.offset ?? '0', 10);
      const limit = Number.isFinite(limitArg) && limitArg > 0 && limitArg <= 500
        ? limitArg
        : 100;
      const offset = Number.isFinite(offsetArg) && offsetArg >= 0 ? offsetArg : 0;
      const result = await listServerApiKeys(pool, { active: Boolean(options.active), teamId: teamFilter, limit, offset });
      console.log(JSON.stringify({
        teamId: teamFilter,
        limit,
        offset,
        count: result.rows.length,
        keys: result.rows.map(row => ({
          id: row.id,
          teamId: row.team_id,
          projectId: row.project_id,
          scopes: row.scopes,
          status: row.revoked_at ? 'revoked' : 'active',
          lastUsedAt: row.last_used_at?.toISOString() ?? null,
          expiresAt: row.expires_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
        })),
      }, null, 2));
      return;
    }

    if (sub === 'revoke') {
      const id = argv[1];
      if (!id) {
        console.error('Usage: server-service server api-key revoke <id>');
        process.exit(1);
      }
      const result = await pool.query(
        `UPDATE api_keys SET revoked_at = now()
         WHERE id = $1 AND revoked_at IS NULL
         RETURNING id`,
        [id],
      );
      if (result.rowCount === 0) {
        console.error(`API key not found or already revoked: ${id}`);
        process.exit(1);
      }
      console.log(JSON.stringify({ id, status: 'revoked' }, null, 2));
      return;
    }

    console.error(`Unknown server api-key subcommand: ${sub ?? '(none)'}`);
    console.error('Usage: server-service server api-key create|list|revoke|migrate-scopes');
    process.exit(1);
  } finally {
  }
}

const DEFAULT_SERVER_KEY_SCOPES = ['memories:read', 'memories:write'];

export async function migrateServerPostgresApiKeyScopes(argv: string[]): Promise<void> {
  const id = argv[0] && !argv[0].startsWith('--') ? argv[0] : undefined;
  const options = parseFlagArgs(argv);
  if (!id) {
    console.error('Usage: server-service server api-key migrate-scopes <id> [--scope a,b]');
    process.exit(1);
  }
  const scopes = (options.scope ?? options.scopes ?? DEFAULT_SERVER_KEY_SCOPES.join(','))
    .split(',')
    .map(scope => scope.trim())
    .filter(Boolean);

  const { getSharedPostgresPool } = await import('../../storage/postgres/index.js');
  const pool = getSharedPostgresPool({ requireDatabaseUrl: true });
  const result = await pool.query<{ id: string; scopes: unknown }>(
    `UPDATE api_keys
       SET scopes = $2::jsonb, updated_at = now()
     WHERE id = $1 AND revoked_at IS NULL
     RETURNING id, scopes`,
    [id, JSON.stringify(scopes)],
  );
  if (result.rowCount === 0) {
    console.error(`API key not found or revoked: ${id}`);
    process.exit(1);
  }
  console.log(JSON.stringify({ id, scopes, status: 'scopes-migrated' }, null, 2));
}

export async function runServerJobsCli(argv: string[]): Promise<void> {
  try {
    assertServerRuntimeForCli('jobs');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const sub = (argv[0] && !argv[0].startsWith('--') ? argv[0] : 'list').toLowerCase();

  const { getSharedPostgresPool } = await import('../../storage/postgres/index.js');
  const pool = getSharedPostgresPool({ requireDatabaseUrl: true });

  if (sub === 'inspect') {
    const id = argv[1];
    if (!id) {
      console.error('Usage: server-service server jobs inspect <id>');
      process.exit(1);
    }
    const result = await pool.query(
      `SELECT id, project_id, team_id, source_type, source_id, status, attempts,
              max_attempts, created_at, completed_at, failed_at, last_error, payload
         FROM observation_generation_jobs WHERE id = $1`,
      [id],
    );
    if (result.rowCount === 0) {
      console.error(`Generation job not found: ${id}`);
      process.exit(1);
    }
    console.log(JSON.stringify(result.rows[0], null, 2));
    return;
  }

  const options = parseFlagArgs(sub === 'list' ? argv.slice(1) : argv);
  const status = options.status ?? null;
  const limitArg = Number.parseInt(options.limit ?? '50', 10);
  const limit = Number.isFinite(limitArg) && limitArg > 0 && limitArg <= 500 ? limitArg : 50;
  const params: unknown[] = [limit];
  let where = '';
  if (status) {
    params.unshift(status);
    where = 'WHERE status = $1';
  }
  const limitIdx = params.length;
  const result = await pool.query<{
    id: string;
    project_id: string;
    team_id: string;
    source_type: string;
    status: string;
    attempts: number;
    created_at: Date;
  }>(
    `SELECT id, project_id, team_id, source_type, status, attempts, created_at
       FROM observation_generation_jobs
       ${where}
       ORDER BY created_at DESC
       LIMIT $${limitIdx}`,
    params,
  );
  console.log(JSON.stringify({
    status: status ?? 'any',
    count: result.rows.length,
    jobs: result.rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      teamId: row.team_id,
      sourceType: row.source_type,
      status: row.status,
      attempts: row.attempts,
      createdAt: row.created_at.toISOString(),
    })),
  }, null, 2));
}

interface CliFlagValues {
  scope?: string;
  scopes?: string;
  team?: string;
  project?: string;
  name?: string;
  actor?: string;
  role?: string;
  'team-wide'?: boolean;
  limit?: string;
  offset?: string;
  status?: string;
  active?: boolean;
}

function parseFlagArgs(argv: string[]): CliFlagValues {
  return parseArgs({
    args: argv,
    options: {
      scope: { type: 'string' },
      scopes: { type: 'string' },
      team: { type: 'string' },
      project: { type: 'string' },
      name: { type: 'string' },
      actor: { type: 'string' },
      role: { type: 'string' },
      'team-wide': { type: 'boolean' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      status: { type: 'string' },
      active: { type: 'boolean' },
    },
    strict: false,
    allowPositionals: true,
  }).values as CliFlagValues;
}

export async function runServerGenerationWorker(): Promise<void> {
  const { validateServerEnv, createServerService } = await import('./create-server-service.js');
  validateServerEnv();
  delete process.env.MEMINDEX_GENERATION_DISABLED;
  const service = await createServerService();
  const state = service.getRuntimeState();
  logger.info('SYSTEM', 'Server generation worker started (no HTTP)', {
    pid: process.pid,
    queue: state.boundaries.queueManager,
    generation: state.boundaries.generationWorkerManager,
  });
  console.log(JSON.stringify({ status: 'worker-running', runtime: SERVER_RUNTIME, pid: process.pid }));

  const release = holdProcessOpen();
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await service.stop();
    } finally {
      release();
      process.exit(0);
    }
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

function getServerPort(): number {
  const parsed = Number.parseInt(process.env.MEMINDEX_SERVER_PORT ?? '', 10);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  return userServerPort();
}

function spawnServerDaemon(port: number): number | undefined {
  const scriptPath = typeof __filename !== 'undefined' ? __filename : fileURLToPath(import.meta.url);
  mkdirSync(paths.dataDir(), { recursive: true });
  const child = spawn(process.execPath, [BUN_NO_AUTO_INSTALL_FLAG, scriptPath, '--daemon'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: paths.dataDir(),
    env: {
      ...sanitizeEnv(process.env),
      MEMINDEX_SERVER_PORT: String(port),
    },
  });
  child.unref();
  return child.pid;
}

function writeServerState(state: ServerRuntimeState): void {
  mkdirSync(dirname(paths.serverRuntime()), { recursive: true });
  const pidInfo: PidInfo = {
    pid: state.pid,
    port: state.port,
    startedAt: state.startedAt,
    startToken: captureProcessStartToken(state.pid) ?? undefined,
  };
  writeFileSync(paths.serverPid(), JSON.stringify(pidInfo, null, 2));
  writeFileSync(paths.serverPort(), `${state.port}\n`);
  writeFileSync(paths.serverRuntime(), JSON.stringify(state, null, 2));
}

function readServerPidFile(): PidInfo | null {
  if (!existsSync(paths.serverPid())) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(paths.serverPid(), 'utf-8')) as PidInfo;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Failed to read server PID file', { path: paths.serverPid() }, err);
    return null;
  }
}

function readServerRuntimeState(): ServerRuntimeState | null {
  if (!existsSync(paths.serverRuntime())) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(paths.serverRuntime(), 'utf-8')) as ServerRuntimeState;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Failed to read server runtime state file', { path: paths.serverRuntime() }, err);
    return null;
  }
}

function removeServerState(): void {
  rmSync(paths.serverPid(), { force: true });
  rmSync(paths.serverPort(), { force: true });
  rmSync(paths.serverRuntime(), { force: true });
}

async function isPortInUse(port: number, host: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ port, host });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function waitForPidExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!verifyPidFileOwnership({ pid, port: 0, startedAt: '' })) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

if (
  process.argv[1]?.endsWith('ServerService.ts') ||
  process.argv[1]?.endsWith('server-service.cjs') ||
  process.argv[1]?.endsWith('ServerBetaService.ts') ||
  process.argv[1]?.endsWith('server-beta-service.cjs')
) {
  runServerServiceCli().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
