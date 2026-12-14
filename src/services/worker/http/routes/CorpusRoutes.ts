
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { CorpusStore, CORPUS_NAME_PATTERN, CORPUS_NAME_ERROR } from '../../knowledge/CorpusStore.js';
import { CorpusBuilder } from '../../knowledge/CorpusBuilder.js';
import { KnowledgeAgent } from '../../knowledge/KnowledgeAgent.js';
import type { CorpusFilter } from '../../knowledge/types.js';
import { resolveDateBound } from '../../../../shared/date-bounds.js';
import { logger } from '../../../../utils/logger.js';
import { AppError } from '../../../server/ErrorHandler.js';
import { CORPUS_STREAM_ABSOLUTE_CAP_MS } from '../../../../servers/corpus-worker-stream.js';

const stringArrayLike = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
    }
    return value.split(',').map((part) => part.trim()).filter(Boolean);
  }
  return value;
}, z.array(z.string().min(1)).optional());

const positiveIntegerLike = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}, z.number().int().positive().optional());

const buildCorpusSchema = z.object({
  name: z.string().min(1).regex(CORPUS_NAME_PATTERN, CORPUS_NAME_ERROR),
  description: z.string().optional(),
  project: z.string().optional(),
  // Saved observations retain the type IDs of the mode that wrote them, even
  // after the active mode changes. Match search's string filters, not a coding-only enum.
  types: stringArrayLike,
  concepts: stringArrayLike,
  files: stringArrayLike,
  query: z.string().optional(),
  date_start: z.string().optional(),
  date_end: z.string().optional(),
  dateStart: z.string().optional(),
  dateEnd: z.string().optional(),
  limit: positiveIntegerLike,
}).passthrough();

const queryCorpusSchema = z.object({
  question: z.string().trim().min(1),
}).passthrough();

interface CorpusOutcome {
  status: number;
  body: Record<string, unknown>;
}

const DEFAULT_CORPUS_SSE_HEARTBEAT_INTERVAL_MS = 10_000;
const activeCorpusOperations = new Set<string>();
const corpusOperationKey = (name: string): string => name.trim().toLowerCase();

export interface CorpusRoutesOptions {
  sseHeartbeatIntervalMs?: number;
  requestDeadlineMs?: number;
}

function clientAcceptsEventStream(req: Request): boolean {
  const acceptHeader = req.headers.accept;
  return typeof acceptHeader === 'string' && acceptHeader.includes('text/event-stream');
}

function writeSseEvent(res: Response, eventName: 'result' | 'error', data: Record<string, unknown>): void {
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

export class CorpusRoutes extends BaseRouteHandler {
  private readonly sseHeartbeatIntervalMs: number;
  private readonly requestDeadlineMs: number;

  constructor(
    private corpusStore: CorpusStore,
    private corpusBuilder: CorpusBuilder,
    private knowledgeAgent: KnowledgeAgent,
    options: CorpusRoutesOptions = {}
  ) {
    super();
    this.sseHeartbeatIntervalMs = options.sseHeartbeatIntervalMs ?? DEFAULT_CORPUS_SSE_HEARTBEAT_INTERVAL_MS;
    // Stop no later than the MCP client, including for callers using JSON.
    this.requestDeadlineMs = options.requestDeadlineMs ?? CORPUS_STREAM_ABSOLUTE_CAP_MS;
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/corpus', validateBody(buildCorpusSchema), this.handleBuildCorpus.bind(this));
    app.get('/api/corpus', this.handleListCorpora.bind(this));
    app.get('/api/corpus/:name', this.handleGetCorpus.bind(this));
    app.delete('/api/corpus/:name', this.handleDeleteCorpus.bind(this));
    app.post('/api/corpus/:name/rebuild', this.handleRebuildCorpus.bind(this));
    app.post('/api/corpus/:name/prime', this.handlePrimeCorpus.bind(this));
    app.post('/api/corpus/:name/query', validateBody(queryCorpusSchema), this.handleQueryCorpus.bind(this));
    app.post('/api/corpus/:name/reprime', this.handleReprimeCorpus.bind(this));
  }

  private corpusNotFoundBody(name: string): Record<string, unknown> {
    return {
      error: `Corpus "${name}" not found`,
      fix: 'Check the corpus name or build a new one',
      available: this.corpusStore.list().map(c => c.name)
    };
  }

  private corpusNotFound(res: Response, name: string): void {
    res.status(404).json(this.corpusNotFoundBody(name));
  }

  private corpusNotFoundOutcome(name: string): CorpusOutcome {
    return { status: 404, body: this.corpusNotFoundBody(name) };
  }

  private async runLongCorpusWork(
    req: Request,
    res: Response,
    name: string,
    work: (abortController: AbortController) => Promise<CorpusOutcome>
  ): Promise<void> {
    if (this.rejectBusyCorpus(res, name)) return;
    const key = corpusOperationKey(name);
    activeCorpusOperations.add(key);
    let underlyingWork: Promise<unknown> = Promise.resolve();
    const release = (): void => { activeCorpusOperations.delete(key); };
    try {
      await this.runAdmittedCorpusWork(req, res, (controller) => {
        const promise = work(controller);
        underlyingWork = promise;
        return promise;
      });
    } finally {
      // A timeout answers the caller before a build that ignores abort settles.
      // Keep it locked so that late writes cannot undo a delete or rebuild.
      underlyingWork.then(release, release);
    }
  }

  private rejectBusyCorpus(res: Response, name: string): boolean {
    if (!activeCorpusOperations.has(corpusOperationKey(name))) return false;
    res.status(409).json({ error: `Corpus "${name}" already has an operation in progress`, code: 'CORPUS_BUSY' });
    return true;
  }

  private runAdmittedCorpusWork(
    req: Request,
    res: Response,
    work: (abortController: AbortController) => Promise<CorpusOutcome>
  ): Promise<void> {
    const abortController = new AbortController();
    let workSettled = false;
    let disconnected = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    const stopHeartbeat = (): void => {
      if (heartbeatTimer !== null) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    };
    const abortWhenClientDisconnects = (): void => {
      if (workSettled || abortController.signal.aborted) return;
      disconnected = true;
      stopHeartbeat();
      abortController.abort(new Error(`Client disconnected before ${req.path} finished`));
    };
    const clientSocket = req.socket;
    res.on('close', abortWhenClientDisconnects);
    clientSocket.on('close', abortWhenClientDisconnects);

    const streamAsSse = clientAcceptsEventStream(req);
    if (streamAsSse) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.write(': ping\n\n');
      heartbeatTimer = setInterval(() => res.write(': ping\n\n'), this.sseHeartbeatIntervalMs);
    }

    return new Promise<void>((resolve, reject) => {
      const finish = (outcome: CorpusOutcome | null, error: unknown): void => {
        if (workSettled) return;
        workSettled = true;
        stopHeartbeat();
        if (deadlineTimer !== null) clearTimeout(deadlineTimer);
        res.off('close', abortWhenClientDisconnects);
        clientSocket.off('close', abortWhenClientDisconnects);
        const failure = error === null ? null : error instanceof Error ? error : new Error(String(error));
        if (disconnected) {
          logger.info('HTTP', 'Corpus request abandoned by client; underlying work aborted', {
            path: req.path, workError: failure?.message,
          });
          res.end();
          resolve();
          return;
        }
        try {
          if (!streamAsSse) {
            if (failure) { reject(failure); return; }
            if (outcome!.status === 200) res.json(outcome!.body);
            else res.status(outcome!.status).json(outcome!.body);
          } else if (failure) {
            this.handleError(res, failure);
            writeSseEvent(res, 'error', { ...this.errorResponseBody(failure), status: this.errorStatusCode(failure) });
          } else {
            writeSseEvent(res, outcome!.status === 200 ? 'result' : 'error', outcome!.status === 200
              ? outcome!.body : { ...outcome!.body, status: outcome!.status });
          }
          resolve();
        } catch (writeError) {
          reject(writeError);
        } finally {
          if (streamAsSse) res.end();
        }
      };
      deadlineTimer = setTimeout(() => {
        const error = new AppError(`Corpus request ${req.path} timed out after ${this.requestDeadlineMs}ms`, 504, 'CORPUS_REQUEST_TIMEOUT');
        if (!abortController.signal.aborted) abortController.abort(error);
        finish(null, error);
      }, this.requestDeadlineMs);
      try {
        work(abortController).then(outcome => finish(outcome, null), error => finish(null, error));
      } catch (error) {
        finish(null, error);
      }
    });
  }

  private handleBuildCorpus = this.wrapHandler((req: Request, res: Response) => {
    const body = req.body as z.infer<typeof buildCorpusSchema>;
    const dateStart = body.date_start ?? body.dateStart;
    const dateEnd = body.date_end ?? body.dateEnd;
    if (dateStart) resolveDateBound(dateStart, 'start');
    if (dateEnd) resolveDateBound(dateEnd, 'end');
    return this.runLongCorpusWork(req, res, body.name, () => this.buildCorpus(body, dateStart, dateEnd));
  });

  private async buildCorpus(
    body: z.infer<typeof buildCorpusSchema>,
    dateStart: string | undefined,
    dateEnd: string | undefined,
  ): Promise<CorpusOutcome> {
    const { name, description, project, types, concepts, files, query, limit } = body;
    // The worker holds the per-name operation lock through the builder's write.
    if (this.corpusStore.exists(name)) {
      return {
        status: 409,
        body: {
          code: 'CORPUS_ALREADY_EXISTS',
          error: `Corpus "${name}" already exists`,
          fix: 'Use rebuild_corpus to refresh the corpus with its saved filter, or choose a new name.',
        },
      };
    }

    const filter: CorpusFilter = {};
    if (project) filter.project = project;
    if (types && types.length > 0) filter.types = types;
    if (concepts && concepts.length > 0) filter.concepts = concepts;
    if (files && files.length > 0) filter.files = files;
    if (query) filter.query = query;
    if (dateStart) filter.date_start = dateStart;
    if (dateEnd) filter.date_end = dateEnd;
    if (limit !== undefined) filter.limit = limit;

    logger.info('SEARCH', 'Building corpus', { name, project, filterKeys: Object.keys(filter) });
    const corpus = await this.corpusBuilder.build(name, description || '', filter);

    const { observations, api_history, ...metadata } = corpus;
    return { status: 200, body: metadata };
  }

  private handleListCorpora = this.wrapHandler((_req: Request, res: Response): void => {
    const corpora = this.corpusStore.list();
    res.json({
      content: [{ type: 'text', text: JSON.stringify(corpora, null, 2) }]
    });
  });

  private handleGetCorpus = this.wrapHandler((req: Request, res: Response): void => {
    const name = this.toStringParam(req.params.name);
    const corpus = this.corpusStore.read(name);

    if (!corpus) {
      this.corpusNotFound(res, name);
      return;
    }

    const { observations, api_history, ...metadata } = corpus;
    res.json(metadata);
  });

  private handleDeleteCorpus = this.wrapHandler((req: Request, res: Response): void => {
    const name = this.toStringParam(req.params.name);
    if (this.rejectBusyCorpus(res, name)) return;
    const existed = this.corpusStore.delete(name);

    if (!existed) {
      this.corpusNotFound(res, name);
      return;
    }

    res.json({ success: true });
  });

  private handleRebuildCorpus = this.wrapHandler((req: Request, res: Response) => this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), async () => {
    const name = this.toStringParam(req.params.name);
    const previousCorpus = this.corpusStore.read(name);

    if (!previousCorpus) return this.corpusNotFoundOutcome(name);

    const force = req.body?.force === true;
    const previousCount = previousCorpus.stats.observation_count;

    const corpus = await this.corpusBuilder.build(name, previousCorpus.description, previousCorpus.filter, { writeFile: false });
    const newCount = corpus.stats.observation_count;

    if (!force && this.isDestructiveShrink(previousCount, newCount)) {
      return {
        status: 409,
        body: {
          error: `Rebuild would shrink corpus "${name}" from ${previousCount} to ${newCount} observations`,
          fix: 'The previous corpus was kept. Re-run with force=true to accept the smaller result, or check the stored date filter.',
          filter: previousCorpus.filter,
          previous_count: previousCount,
          rebuilt_count: newCount,
        },
      };
    }

    this.corpusStore.write(corpus);
    const { observations, api_history, ...metadata } = corpus;
    return { status: 200, body: metadata };
  }));

  private isDestructiveShrink(previousCount: number, newCount: number): boolean {
    return previousCount >= 4 && newCount <= previousCount / 2;
  }

  private handlePrimeCorpus = this.wrapHandler((req: Request, res: Response) => this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), async (abortController) => {
    const name = this.toStringParam(req.params.name);
    const corpus = this.corpusStore.read(name);

    if (!corpus) return this.corpusNotFoundOutcome(name);

    const sessionId = await this.knowledgeAgent.prime(corpus, { abortController });
    return { status: 200, body: { session_id: sessionId, name: corpus.name } };
  }));

  private handleQueryCorpus = this.wrapHandler((req: Request, res: Response) => this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), async (abortController) => {
    const name = this.toStringParam(req.params.name);
    const corpus = this.corpusStore.read(name);

    if (!corpus) return this.corpusNotFoundOutcome(name);

    const { question } = req.body;
    const result = await this.knowledgeAgent.query(corpus, question, { abortController });
    return { status: 200, body: { answer: result.answer, session_id: result.session_id } };
  }));

  private handleReprimeCorpus = this.wrapHandler((req: Request, res: Response) => this.runLongCorpusWork(req, res, this.toStringParam(req.params.name), async (abortController) => {
    const name = this.toStringParam(req.params.name);
    const corpus = this.corpusStore.read(name);

    if (!corpus) return this.corpusNotFoundOutcome(name);

    const sessionId = await this.knowledgeAgent.reprime(corpus, { abortController });
    return { status: 200, body: { session_id: sessionId, name: corpus.name } };
  }));
}
