
import type { ObservationQueueHealth, ObservationQueueHealthLaneSnapshot } from '../../server/queue/queue-health-types.js';
import express, { Request, Response, Application, RequestHandler } from 'express';
import http from 'http';
import * as fs from 'fs';
import path from 'path';
import { ALLOWED_OPERATIONS, ALLOWED_TOPICS } from './allowed-constants.js';
import { logger } from '../../utils/logger.js';
import {
  createCorsMiddleware,
  createForeignPageDeleteGuard,
  createMiddleware,
  createRemoteReadOnlyGuard,
  allowsRemoteTvRead,
  createWorkerHostGuard,
  requireLocalhost,
  type RemoteReadOnlyOptions,
  type WorkerOriginPolicy,
} from '../worker/http/middleware.js';
import { errorHandler, notFoundHandler } from './ErrorHandler.js';
import { requireDirectLoopback } from '../../server/middleware/require-direct-loopback.js';
import { getSupervisor } from '../../supervisor/index.js';
import { isPidAlive } from '../../supervisor/process-registry.js';
import { ENV_PREFIXES, ENV_EXACT_MATCHES } from '../../supervisor/env-sanitizer.js';
import { flushResponseThen } from './flushResponseThen.js';
import { getUptimeSeconds } from '../../shared/uptime.js';
import { snapshotDependencyHealth, type DependencyHealthSnapshot, type DependencyStatus } from '../../shared/dependency-health.js';
import { globalRateLimitStore } from '../worker/RateLimitStore.js';
import type { MeaningSearchStatus } from '../sync/native-vector/embedder.js';
import type { ChromaCrashState } from '../sync/ChromaMcpManager.js';
import { clearWindowsListenSocketInherit } from '../../shared/windows-listen-socket.js';
import { getOrCreateWorkerSecret, isWorkerChallenge, workerIdentityProof, WORKER_CHALLENGE_PARAM } from '../../shared/worker-auth.js';
import { createWorkerAccessAuth } from '../worker/http/worker-access-auth.js';
import { TERMINAL_INIT_PHASES, type InitPhaseSource, type InitPhaseState } from './init-phase.js';

const READY_STREAM_PING_INTERVAL_MS = 2000;

const INSTRUCTIONS_BASE_DIR: string = path.resolve(__dirname, '../skills/mem-search');
const INSTRUCTIONS_OPERATIONS_DIR: string = path.join(INSTRUCTIONS_BASE_DIR, 'operations');
const INSTRUCTIONS_SKILL_PATH: string = path.join(INSTRUCTIONS_BASE_DIR, 'SKILL.md');

let skillMdCache: { text: string | null } | undefined;

function getSkillMd(): string | null {
  if (skillMdCache) {
    return skillMdCache.text;
  }
  let text: string | null;
  try {
    text = fs.readFileSync(INSTRUCTIONS_SKILL_PATH, 'utf-8');
    logger.debug('SYSTEM', 'Cached SKILL.md on first request', {
      path: INSTRUCTIONS_SKILL_PATH,
      bytes: Buffer.byteLength(text, 'utf-8'),
    });
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'SKILL.md not present, /api/instructions will 404 for topic queries', {
      path: INSTRUCTIONS_SKILL_PATH,
      message: error instanceof Error ? error.message : String(error),
    });
    text = null;
  }
  skillMdCache = { text };
  return text;
}

let operationContentCache: ReadonlyMap<string, string> | undefined;

function getOperationContent(): ReadonlyMap<string, string> {
  if (operationContentCache) {
    return operationContentCache;
  }
  const map = new Map<string, string>();
  for (const operation of ALLOWED_OPERATIONS) {
    const operationPath = path.join(INSTRUCTIONS_OPERATIONS_DIR, `${operation}.md`);
    try {
      map.set(operation, fs.readFileSync(operationPath, 'utf-8'));
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'Operation instruction file not present', {
        path: operationPath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (map.size > 0) {
    logger.debug('SYSTEM', 'Cached operation instruction files on first request', {
      count: map.size,
      operations: Array.from(map.keys()),
    });
  }
  operationContentCache = map;
  return map;
}

declare const __DEFAULT_PACKAGE_VERSION__: string;
const BUILT_IN_VERSION = typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined'
  ? __DEFAULT_PACKAGE_VERSION__
  : 'development';

export interface RouteHandler {
  setupRoutes(app: Application): void;
}

export interface AiStatus {
  provider: string;
  authMethod: string;
  lastInteraction: {
    timestamp: number;
    success: boolean;
    error?: string;
  } | null;
}

export interface ServerOptions {
  localWorkerDataDir?: string;
  getInitializationComplete: () => boolean;
  initPhaseSource?: InitPhaseSource;
  getLastSavedAt?: () => number | null;
  getNotesPaused?: () => boolean;
  readyStreamPingIntervalMs?: number;
  getMcpReady: () => boolean;
  onShutdown: (reason?: 'stop' | 'restart') => Promise<void>;
  onRestart: () => Promise<void>;
  isStandby?: () => boolean;
  onPromote?: () => Promise<void>;
  workerPath: string;
  runtime?: string;
  getAiStatus: () => AiStatus;
  getDependencyHealth?: () => DependencyHealthSnapshot;
  getMeaningSearchStatus?: () => MeaningSearchStatus;
  getChromaCrashState?: () => ChromaCrashState | undefined;
  /** Hosted server only: the note queue's state. A dead queue makes /api/health answer 503. */
  getQueueHealth?: () => ObservationQueueHealth | null | Promise<ObservationQueueHealth | null>;
  /** Mounted before the CORS guard, for routes that answer cross-origin or same-origin browser forms themselves. */
  earlyRoutes?: RouteHandler[];
  preBodyParserRoutes?: RouteHandler[];
  securityHeaders?: boolean;
  remoteReadOnly?: RemoteReadOnlyOptions;
  originPolicy?: WorkerOriginPolicy;
  strictAdminGuard?: boolean;
}

export function applySecurityHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Origin-Agent-Cluster', '?1');
  res.removeHeader('X-Powered-By');
}

export interface ServerRouteEntry {
  method: string;
  path: string;
  permission: string | null;
}

function probeQueueHealth(
  queue: ObservationQueueHealth | null,
): {
  engine: 'bullmq';
  redis: { status: ObservationQueueHealth['redis']['status'] };
  lanes?: Array<Omit<ObservationQueueHealthLaneSnapshot, 'unavailableReason'>>;
} | null {
  if (!queue) return null;
  return {
    engine: queue.engine,
    redis: { status: queue.redis.status },
    ...(queue.lanes
      ? { lanes: queue.lanes.map(({ unavailableReason: _unavailableReason, ...lane }) => lane) }
      : {}),
  };
}

/**
 * The dependency rows a probe reads. `message` is the fixed public label for
 * the status (the words `memindex status` prints), not the recorded error:
 * that text can quote a path, such as a CLAUDE_CODE_PATH that points at a
 * missing file. The recorded message, the resolved executable and its
 * fingerprint stay on `/api/admin/doctor`, where `memindex doctor` reads them.
 * `remediation` is one of the fixed remedies in dependency-health.ts.
 */
function probeDependencies(
  snapshot: DependencyHealthSnapshot,
): { degraded: boolean; statuses: Array<Omit<DependencyStatus, 'executablePath' | 'executableFingerprint'>> } {
  return {
    degraded: snapshot.degraded,
    statuses: snapshot.statuses.map(status => ({
      dependency: status.dependency,
      kind: status.kind,
      message: status.dependency === 'claude_cli' && status.kind === 'setup_required'
        ? 'Claude CLI setup required'
        : status.dependency === 'codex_cli' && status.kind === 'setup_required'
          ? 'Codex CLI setup required'
          : status.dependency === 'uvx' && status.kind === 'vector_search_unavailable'
            ? 'uvx unavailable for vector search'
            : `${status.dependency}: ${status.kind}`,
      ...(status.remediation !== undefined ? { remediation: status.remediation } : {}),
      recordedAtMs: status.recordedAtMs,
    })),
  };
}

export class Server {
  readonly app: Application;
  private server: http.Server | null = null;
  private lastRequestAt: number | null = null;
  private lastResponseFinishedAt: number | null = null;
  private inFlightRequests = 0;
  private readonly options: ServerOptions;
  private readonly startTime: number = Date.now();
  private routesFinalizedFlag = false;
  private readonly workerSecret: string | null = null;

  constructor(options: ServerOptions) {
    this.options = options;
    this.app = express();
    this.app.disable('x-powered-by');
    if (options.localWorkerDataDir !== undefined) {
      const remoteReadOnly = options.remoteReadOnly;
      this.workerSecret = getOrCreateWorkerSecret(options.localWorkerDataDir);
      this.app.use(createWorkerAccessAuth(this.workerSecret,
        options.originPolicy ?? { allowedOrigins: [], workerHost: 'localhost' },
        remoteReadOnly ? { acceptsRemoteRead: req => allowsRemoteTvRead(req, remoteReadOnly.getToken()) } : {}));
      this.app.use((_req, res, next) => {
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'DENY');
        next();
      });
    } else {
      logger.warn('SECURITY', 'No data folder was given, so this server does not check the install secret on reads or writes');
    }
    this.setupRemoteReadOnlyGuard();
    this.setupSecurityHeaders();
    this.options.earlyRoutes?.forEach(handler => handler.setupRoutes(this.app));
    this.setupCors();
    this.setupPreBodyParserRoutes();
    this.setupMiddleware();
    this.setupCoreRoutes();
  }

  getHttpServer(): http.Server | null {
    return this.server;
  }

  listRoutes(): ServerRouteEntry[] {
    const stack = (this.app.router as { stack?: unknown[] } | undefined)?.stack ?? [];
    const routes: ServerRouteEntry[] = [];
    for (const raw of stack) {
      const layer = raw as {
        name?: string;
        route?: { path: string; methods: Record<string, boolean>; stack?: Array<{ handle?: unknown }> };
      };
      if (layer.route) {
        const permissions = (layer.route.stack ?? [])
          .map(item => (item.handle as { permission?: unknown } | undefined)?.permission)
          .filter((p): p is string => typeof p === 'string');
        const permission = permissions.length === 0 ? null : permissions.join('+');
        for (const method of Object.keys(layer.route.methods)) {
          routes.push({ method: method.toUpperCase(), path: layer.route.path, permission });
        }
      } else if (layer.name === 'serveStatic') {
        routes.push({ method: 'GET', path: '<static files>', permission: null });
      }
    }
    return routes;
  }

  getLastRequestAt(): number | null {
    return this.lastRequestAt;
  }

  getLastResponseFinishedAt(): number | null {
    return this.lastResponseFinishedAt;
  }

  getInFlightRequestCount(): number {
    return this.inFlightRequests;
  }

  private trackRequestActivity(res: Response): void {
    this.lastRequestAt = Date.now();
    this.inFlightRequests++;
    const socket = res.socket;
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      res.off('finish', settle);
      res.off('close', settle);
      socket?.off('close', settle);
      this.inFlightRequests--;
      this.lastRequestAt = Date.now();
    };
    res.once('finish', () => { this.lastResponseFinishedAt = Date.now(); });
    res.on('finish', settle);
    res.on('close', settle);
    socket?.on('close', settle);
  }

  async listen(port: number, host: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const server = http.createServer(this.app);
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        this.server = server;
        clearWindowsListenSocketInherit(server);
        logger.info('SYSTEM', 'HTTP server started', { host, port, pid: process.pid });
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  boundPort(): number | null {
    const address = this.server?.address();
    return address && typeof address === 'object' ? address.port : null;
  }

  async relisten(port: number, host: string): Promise<void> {
    const previous = this.server;
    await this.listen(port, host);
    if (previous && previous !== this.server) {
      previous.close();
      previous.closeIdleConnections?.();
      setTimeout(() => previous.closeAllConnections?.(), 1000).unref?.();
    }
  }

  async close(): Promise<void> {
    if (!this.server) return;

    await new Promise<void>((resolve, reject) => {
      // Stop accepting connections before the sweep, so a reconnecting stream
      // cannot arrive afterward and keep close() waiting indefinitely.
      this.server!.close(err => err ? reject(err) : resolve());
      this.server!.closeAllConnections();
    });

    if (process.platform === 'win32') {
      await new Promise(r => setTimeout(r, 500));
    }

    this.server = null;
    logger.info('SYSTEM', 'HTTP server closed');
  }

  registerRoutes(handler: RouteHandler): void {
    if (this.routesFinalizedFlag) {
      throw new Error(`Cannot register ${handler.constructor?.name ?? 'routes'} after finalizeRoutes(): the terminal 404 handler would answer every request first`);
    }
    handler.setupRoutes(this.app);
  }

  get routesFinalized(): boolean {
    return this.routesFinalizedFlag;
  }

  /** Mount terminal handlers once, after the final route. */
  finalizeRoutes(): void {
    if (this.routesFinalizedFlag) throw new Error('finalizeRoutes() was already called');
    this.routesFinalizedFlag = true;
    this.app.use(notFoundHandler);

    this.app.use(errorHandler);
  }

  private setupMiddleware(): void {
    this.app.use((_req: Request, res: Response, next: () => void) => {
      this.trackRequestActivity(res);
      next();
    });
    const middlewares = createMiddleware();
    middlewares.forEach(mw => this.app.use(mw));
  }

  private setupRemoteReadOnlyGuard(): void {
    if (!this.options.remoteReadOnly) {
      return;
    }
    this.app.use(createRemoteReadOnlyGuard(this.options.remoteReadOnly));
  }

  private setupSecurityHeaders(): void {
    if (!this.options.securityHeaders) {
      return;
    }
    this.app.use((_req: Request, res: Response, next: () => void) => {
      applySecurityHeaders(res);
      next();
    });
  }

  private setupCors(): void {
    if (this.options.originPolicy) {
      this.app.use(createWorkerHostGuard(this.options.originPolicy));
      this.app.use(createForeignPageDeleteGuard(this.options.originPolicy));
    }
    this.app.use(createCorsMiddleware(this.options.originPolicy));
  }

  private setupPreBodyParserRoutes(): void {
    this.options.preBodyParserRoutes?.forEach(handler => handler.setupRoutes(this.app));
  }

  private handleReadyStream(req: Request, res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const source = this.options.initPhaseSource;
    const readPhase = (): InitPhaseState => source
      ? source.getInitPhase()
      : { phase: this.options.getInitializationComplete() ? 'ready' : 'starting' };

    let finished = false;
    let lastSentPhase: string | null = null;
    let unsubscribe: (() => void) | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const socket = req.socket;
    const cleanup = () => {
      finished = true;
      if (pingTimer !== null) { clearInterval(pingTimer); pingTimer = null; }
      if (unsubscribe !== null) { unsubscribe(); unsubscribe = null; }
      res.off('close', cleanup);
      socket.off('close', cleanup);
    };

    const send = (state: InitPhaseState) => {
      if (finished || state.phase === lastSentPhase) return;
      lastSentPhase = state.phase;
      const payload = {
        phase: state.phase,
        ...(state.message !== undefined ? { message: state.message } : {}),
        version: BUILT_IN_VERSION,
        pid: process.pid,
      };
      res.write(`event: phase\ndata: ${JSON.stringify(payload)}\n\n`);
      if (TERMINAL_INIT_PHASES.includes(state.phase)) {
        cleanup();
        res.end();
      }
    };

    res.on('close', cleanup);
    socket.on('close', cleanup);
    if (source) unsubscribe = source.subscribeInitPhase(send);
    send(readPhase());
    if (finished) return;

    pingTimer = setInterval(() => {
      if (finished) return;
      res.write(': ping\n\n');
      if (!source) send(readPhase());
    }, this.options.readyStreamPingIntervalMs ?? READY_STREAM_PING_INTERVAL_MS);
  }

  private setupCoreRoutes(): void {
    const adminGuard: RequestHandler[] = this.options.strictAdminGuard
      ? [requireLocalhost, requireDirectLoopback]
      : [requireLocalhost];
    this.app.get('/api/health', async (req: Request, res: Response) => {
      // Anyone may ask whether the worker is up. The paths, the model setup and the dependency
      // state go only to a caller that holds the install secret (a local worker only).
      const detailed = this.options.localWorkerDataDir !== undefined && res.locals.workerAuthenticated === true;
      const hostedProbe = this.options.localWorkerDataDir === undefined;
      const dependencyHealth = detailed || hostedProbe
        ? (this.options.getDependencyHealth ? this.options.getDependencyHealth() : snapshotDependencyHealth())
        : undefined;
      const queueHealth = this.options.getQueueHealth ? await this.options.getQueueHealth() : null;
      const queueDegraded = queueHealth?.engine === 'bullmq' && queueHealth.redis.status === 'error';
      res.status(queueDegraded ? 503 : 200).json({
        status: queueDegraded ? 'degraded' : 'ok',
        ...(this.options.runtime ? { runtime: this.options.runtime } : {}),
        version: BUILT_IN_VERSION,
        ...(detailed ? { workerPath: this.options.workerPath } : {}),
        ...(this.options.localWorkerDataDir !== undefined ? { dataDir: this.options.localWorkerDataDir } : {}),
        uptime: getUptimeSeconds(this.startTime),
        ...((detailed || hostedProbe) ? {
          managed: process.env.MEMINDEX_MANAGED === 'true',
          hasIpc: typeof process.send === 'function',
          platform: process.platform,
        } : {}),
        pid: process.pid,
        initialized: this.options.getInitializationComplete(),
        ...(this.options.isStandby?.() ? { standby: true } : {}),
        mcpReady: this.options.getMcpReady(),
        ...(queueHealth ? { queue: detailed ? queueHealth : probeQueueHealth(queueHealth) } : {}),
        ...(this.workerSecret !== null && isWorkerChallenge(req.query[WORKER_CHALLENGE_PARAM])
          ? { proof: workerIdentityProof(this.workerSecret, req.query[WORKER_CHALLENGE_PARAM]) }
          : {}),
        ...(hostedProbe ? {
          ai: { provider: this.options.getAiStatus().provider },
          dependencies: probeDependencies(dependencyHealth!),
        } : {}),
        ...(detailed ? {
          ai: this.options.getAiStatus(),
          dependencies: dependencyHealth,
          ...(this.options.getMeaningSearchStatus ? {
            meaningSearch: {
              pluginRoot: path.dirname(path.dirname(this.options.workerPath)),
              ...this.options.getMeaningSearchStatus(),
            },
          } : {}),
          rateLimits: globalRateLimitStore.getMostRecentByWindow(),
        } : {}),
      });
    });

    this.app.get('/api/readiness', (_req: Request, res: Response) => {
      if (this.options.getInitializationComplete()) {
        res.status(200).json({
          status: 'ready',
          mcpReady: this.options.getMcpReady(),
          lastSavedAt: this.options.getLastSavedAt?.() ?? null,
          ...(this.options.getNotesPaused?.() ? { notesPaused: true } : {}),
        });
      } else if (this.options.initPhaseSource?.getInitPhase().phase === 'failed') {
        const reason = this.options.initPhaseSource.getInitPhase().message ?? 'The worker failed to start.';
        res.status(503).json({ status: 'failed', reason, message: reason });
      } else {
        res.status(503).json({
          status: 'initializing',
          message: 'Worker is still initializing, please retry',
        });
      }
    });

    this.app.get('/api/ready', (req: Request, res: Response) => this.handleReadyStream(req, res));

    this.app.get('/api/version', (_req: Request, res: Response) => {
      res.status(200).json({ version: BUILT_IN_VERSION });
    });

    this.app.get('/api/instructions', (req: Request, res: Response) => {
      const topic = (req.query.topic as string) || 'all';
      const operation = req.query.operation as string | undefined;

      if (topic && !ALLOWED_TOPICS.includes(topic)) {
        return res.status(400).json({ error: 'Invalid topic' });
      }

      if (operation && !ALLOWED_OPERATIONS.includes(operation)) {
        return res.status(400).json({ error: 'Invalid operation' });
      }

      if (operation) {
        const cached = getOperationContent().get(operation);
        if (cached === undefined) {
          logger.debug('HTTP', 'Instruction file not available', { operation });
          return res.status(404).json({ error: 'Instruction not found' });
        }
        return res.json({ content: [{ type: 'text', text: cached }] });
      }

      const cachedSkillMd = getSkillMd();
      if (cachedSkillMd === null) {
        logger.debug('HTTP', 'SKILL.md not available', { topic });
        return res.status(404).json({ error: 'Instruction not found' });
      }
      const sectionText = this.extractInstructionSection(cachedSkillMd, topic);
      res.json({ content: [{ type: 'text', text: sectionText }] });
    });

    this.app.post('/api/admin/restart', adminGuard, async (_req: Request, res: Response) => {
      const isWindowsManaged = process.platform === 'win32' &&
        process.env.MEMINDEX_MANAGED === 'true' &&
        process.send;

      if (isWindowsManaged) {
        res.json({ status: 'restarting' });
        logger.info('SYSTEM', 'Sending restart request to wrapper');
        process.send!({ type: 'restart' });
      } else {
        flushResponseThen(res, { status: 'restarting' }, () => this.options.onRestart());
      }
    });

    this.app.post('/api/admin/promote', adminGuard, async (_req: Request, res: Response) => {
      if (!this.options.onPromote || !this.options.isStandby?.()) {
        res.status(409).json({ error: 'not_standby', message: 'This worker is not waiting to take over' });
        return;
      }
      try {
        await this.options.onPromote();
        res.status(200).json({ status: 'promoted', port: this.boundPort(), pid: process.pid });
      } catch (error: unknown) {
        res.status(500).json({ error: 'promote_failed', message: error instanceof Error ? error.message : String(error) });
      }
    });

    this.app.post('/api/admin/shutdown', adminGuard, async (req: Request, res: Response) => {
      const shutdownReason: 'stop' | 'restart' = req.query.reason === 'restart' ? 'restart' : 'stop';
      const isWindowsManaged = process.platform === 'win32' &&
        process.env.MEMINDEX_MANAGED === 'true' &&
        process.send;

      if (isWindowsManaged) {
        res.json({ status: 'shutting_down' });
        logger.info('SYSTEM', 'Sending shutdown request to wrapper');
        process.send!({ type: 'shutdown', reason: shutdownReason });
      } else {
        flushResponseThen(res, { status: 'shutting_down' }, () => this.options.onShutdown(shutdownReason));
      }
    });

    this.app.get('/api/admin/doctor', adminGuard, async (_req: Request, res: Response) => {
      const supervisor = getSupervisor();
      const registry = supervisor.getRegistry();
      const allRecords = registry.getAll();

      const processes = allRecords.map(record => ({
        id: record.id,
        pid: record.pid,
        type: record.type,
        status: isPidAlive(record.pid) ? 'alive' as const : 'dead' as const,
        startedAt: record.startedAt,
      }));

      const deadProcessPids = processes.filter(p => p.status === 'dead').map(p => p.pid);

      const envClean = !Object.keys(process.env).some(key =>
        ENV_EXACT_MATCHES.has(key) || ENV_PREFIXES.some(prefix => key.startsWith(prefix))
      );

      const uptimeSeconds = getUptimeSeconds(this.startTime);
      const hours = Math.floor(uptimeSeconds / 3600);
      const minutes = Math.floor((uptimeSeconds % 3600) / 60);
      const formattedUptime = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
      const chromaCrashState = this.options.getChromaCrashState?.();
      const queueHealth = await this.options.getQueueHealth?.();

      res.json({
        supervisor: {
          running: true,
          pid: process.pid,
          uptime: formattedUptime,
        },
        processes,
        health: {
          deadProcessPids,
          envClean,
          ...(this.options.workerPath ? { workerPath: this.options.workerPath } : {}),
          ...(queueHealth ? { queue: queueHealth } : {}),
          dependencies: this.options.getDependencyHealth
            ? this.options.getDependencyHealth()
            : snapshotDependencyHealth(),
          ...(chromaCrashState
            ? { chroma: chromaCrashState }
            : {}),
        },
      });
    });
  }

  private extractInstructionSection(content: string, topic: string): string {
    const sections: Record<string, string> = {
      'workflow': this.extractBetween(content, '## The Workflow', '## Search Parameters'),
      'search_params': this.extractBetween(content, '## Search Parameters', '## Examples'),
      'examples': this.extractBetween(content, '## Examples', '## Why This Workflow'),
      'all': content
    };

    return sections[topic] || sections['all'];
  }

  private extractBetween(content: string, startMarker: string, endMarker: string): string {
    const startIdx = content.indexOf(startMarker);
    const endIdx = content.indexOf(endMarker);

    if (startIdx === -1) return content;
    if (endIdx === -1) return content.substring(startIdx);

    return content.substring(startIdx, endIdx).trim();
  }
}
