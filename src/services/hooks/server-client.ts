import { sanitizeSpoolValue } from '../../shared/spool-privacy.js';
import { fetchWithTimeout } from '../../shared/worker-utils.js';
import { HOOK_TIMEOUTS, getTimeout } from '../../shared/hook-constants.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';

const DEFAULT_TIMEOUT_MS = getTimeout(HOOK_TIMEOUTS.API_REQUEST);

export type ServerClientErrorKind =
  | 'missing_api_key'
  | 'transport'
  | 'timeout'
  | 'http_error'
  | 'invalid_response';

export class ServerClientError extends Error {
  readonly kind: ServerClientErrorKind;
  readonly status: number | null;
  readonly cause?: unknown;

  constructor(kind: ServerClientErrorKind, message: string, options: {
    status?: number | null;
    cause?: unknown;
  } = {}) {
    super(message);
    this.name = 'ServerClientError';
    this.kind = kind;
    this.status = options.status ?? null;
    this.cause = options.cause;
  }

  isFallbackEligible(): boolean {
    if (this.kind === 'transport' || this.kind === 'timeout' || this.kind === 'missing_api_key') {
      return true;
    }
    if (this.kind === 'http_error') {
      if (this.status !== null && this.status >= 500) return true;
      if (this.status === 429) return true;
    }
    return false;
  }
}

export interface ServerClientConfig {
  serverBaseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

export interface ServerRequestOptions {
  timeoutMs?: number;
}

export interface ServerStartSessionRequest {
  projectId: string;
  externalSessionId?: string | null;
  contentSessionId?: string | null;
  agentId?: string | null;
  agentType?: string | null;
  platformSource?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ServerStartSessionResponse {
  session: {
    id: string;
    projectId: string;
    teamId: string;
    externalSessionId: string | null;
    contentSessionId: string | null;
    [key: string]: unknown;
  };
}

export interface ServerRecordEventRequest {
  projectId: string;
  serverSessionId?: string | null;
  contentSessionId?: string | null;
  memorySessionId?: string | null;
  platformSource?: string | null;
  sourceType: 'hook' | 'worker' | 'provider' | 'server' | 'api';
  eventType: string;
  payload?: unknown;
  occurredAtEpoch: number;
  generate?: boolean;
  branch?: string | null;
}

export interface ServerRecordEventResponse {
  event: {
    id: string;
    projectId: string;
    serverSessionId: string | null;
    [key: string]: unknown;
  };
  generationJob?: {
    id: string;
    status: string;
    [key: string]: unknown;
  };
}

export interface ServerEndSessionRequest {
  sessionId: string;
}

export interface ServerEndSessionResponse {
  session: {
    id: string;
    [key: string]: unknown;
  };
  generationJob?: {
    id: string;
    status: string;
    [key: string]: unknown;
  };
}

export interface ServerAddObservationRequest {
  projectId: string;
  serverSessionId?: string | null;
  contentSessionId?: string | null;
  platformSource?: string | null;
  kind?: string;
  content: string;
  metadata?: Record<string, unknown>;
  generationKey?: string;
  createdAtEpoch?: number;
  branch?: string | null;
  /** Extra top-level fields for servers that read the note under other names (type, text, narrative). */
  fields?: Record<string, unknown>;
}

export interface ServerAddObservationResponse {
  existing?: boolean;
  memory: {
    id: string;
    projectId: string;
    teamId: string;
    serverSessionId: string | null;
    kind: string;
    content: string;
    metadata: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export interface ServerSearchObservationsRequest {
  projectId: string;
  query: string;
  limit?: number;
  platformSource?: string | null;
  branch?: string | null;
}

export interface ServerSearchObservationsResponse {
  observations: Array<{
    id: string;
    projectId: string;
    content: string;
    [key: string]: unknown;
  }>;
}

export interface ServerContextObservationsRequest {
  projectId: string;
  query?: string;
  limit?: number;
  summaryLimit?: number;
  platformSource?: string | null;
  folderProjects?: string[];
  excludeSubagents?: boolean;
  observationTypes?: string[];
  observationConcepts?: string[];
  branch?: string | null;
}

export interface ServerContextObservationsResponse {
  observations: Array<{
    id: string;
    projectId: string;
    content: string;
    [key: string]: unknown;
  }>;
  context: string;
  branchCounts?: { onBranch: number; onProject: number };
}

export interface ServerJobStatusResponse {
  generationJob: {
    id: string;
    status: string;
    [key: string]: unknown;
  };
}

export class ServerClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private branchRejected = false;

  constructor(config: ServerClientConfig) {
    this.baseUrl = stripTrailingSlash(config.serverBaseUrl);
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async startSession(
    input: ServerStartSessionRequest,
    options: ServerRequestOptions = {},
  ): Promise<ServerStartSessionResponse> {
    const body = this.buildStartSessionPayload(input);
    return this.request<ServerStartSessionResponse>('POST', '/v1/sessions/start', body, options);
  }

  async recordEvent(
    input: ServerRecordEventRequest,
    options: ServerRequestOptions = {},
  ): Promise<ServerRecordEventResponse> {
    const body = this.buildEventPayload(input);
    const path = input.generate === false ? '/v1/events?generate=false' : '/v1/events';
    return this.request<ServerRecordEventResponse>('POST', path, body, options);
  }

  async endSession(
    input: ServerEndSessionRequest,
    options: ServerRequestOptions = {},
  ): Promise<ServerEndSessionResponse> {
    if (!input.sessionId) {
      throw new ServerClientError('invalid_response', 'sessionId is required for endSession');
    }
    return this.request<ServerEndSessionResponse>(
      'POST',
      `/v1/sessions/${encodeURIComponent(input.sessionId)}/end`,
      {},
      options,
    );
  }

  async addObservation(
    input: ServerAddObservationRequest,
  ): Promise<ServerAddObservationResponse> {
    const payload = this.buildAddObservationPayload(input);
    if (typeof payload.content === 'string' && payload.content.trim().length === 0) {
      throw new Error('Observation content is empty after removing private tags');
    }
    return this.request<ServerAddObservationResponse>('POST', '/v1/memories', payload);
  }

  async updateObservation(id: string, fields: Record<string, unknown>): Promise<void> {
    if (!id) throw new ServerClientError('invalid_response', 'id is required for updateObservation');
    await this.request<unknown>('PATCH', `/v1/memories/${encodeURIComponent(id)}`, fields);
  }

  async deleteObservation(id: string): Promise<void> {
    if (!id) throw new ServerClientError('invalid_response', 'id is required for deleteObservation');
    await this.request<unknown>('DELETE', `/v1/memories/${encodeURIComponent(id)}`);
  }

  async searchObservations(
    input: ServerSearchObservationsRequest,
  ): Promise<ServerSearchObservationsResponse> {
    return this.request<ServerSearchObservationsResponse>(
      'POST',
      '/v1/search',
      this.buildSearchPayload(input),
    );
  }

  async contextObservations(
    input: ServerContextObservationsRequest,
    options: ServerRequestOptions = {},
  ): Promise<ServerContextObservationsResponse> {
    const payload: Record<string, unknown> = { projectId: input.projectId };
    if (input.query !== undefined) payload.query = input.query;
    if (input.limit !== undefined) payload.limit = input.limit;
    if (input.summaryLimit !== undefined) payload.summaryLimit = input.summaryLimit;
    if (input.platformSource !== undefined) {
      payload.platformSource = normalizePlatformSourceField(input.platformSource);
    }
    if (input.folderProjects && input.folderProjects.length > 0) {
      payload.folderProjects = input.folderProjects;
    }
    if (input.excludeSubagents !== undefined) payload.excludeSubagents = input.excludeSubagents;
    if (input.observationTypes !== undefined) payload.observationTypes = input.observationTypes;
    if (input.observationConcepts !== undefined) payload.observationConcepts = input.observationConcepts;
    if (input.branch) payload.branch = input.branch;
    return this.request<ServerContextObservationsResponse>('POST', '/v1/context', payload, options);
  }

  async getJobStatus(jobId: string): Promise<ServerJobStatusResponse> {
    if (!jobId) {
      throw new ServerClientError('invalid_response', 'jobId is required for getJobStatus');
    }
    return this.request<ServerJobStatusResponse>(
      'GET',
      `/v1/jobs/${encodeURIComponent(jobId)}`,
    );
  }

  buildAddObservationPayload(
    input: ServerAddObservationRequest,
  ): Record<string, unknown> {
    const content = sanitizeSpoolValue(input.content);
    const metadata = input.metadata !== undefined
      ? sanitizeSpoolValue(input.metadata)
      : undefined;
    const kind = input.kind ?? 'manual';
    const metadataTitle = typeof metadata?.title === 'string' && metadata.title.trim().length > 0
      ? metadata.title
      : undefined;
    return {
      ...(input.fields ?? {}),
      projectId: input.projectId,
      kind,
      content,
      ...(metadataTitle ? { title: metadataTitle } : {}),
      ...(input.serverSessionId !== undefined ? { serverSessionId: input.serverSessionId } : {}),
      ...(input.contentSessionId !== undefined ? { contentSessionId: input.contentSessionId } : {}),
      ...(input.platformSource !== undefined
        ? { platformSource: normalizePlatformSourceField(input.platformSource) }
        : {}),
      ...(metadata !== undefined ? { metadata } : {}),
      ...(input.generationKey !== undefined ? { generationKey: input.generationKey } : {}),
      ...(input.createdAtEpoch !== undefined ? { createdAtEpoch: input.createdAtEpoch } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
    };
  }

  buildSearchPayload(
    input: { projectId: string; query: string; limit?: number; platformSource?: string | null; branch?: string | null },
  ): Record<string, unknown> {
    return {
      projectId: input.projectId,
      query: input.query,
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.platformSource !== undefined ? { platformSource: normalizePlatformSourceField(input.platformSource) } : {}),
    };
  }

  buildStartSessionPayload(input: ServerStartSessionRequest): Record<string, unknown> {
    return {
      projectId: input.projectId,
      ...(input.externalSessionId !== undefined ? { externalSessionId: input.externalSessionId } : {}),
      ...(input.contentSessionId !== undefined ? { contentSessionId: input.contentSessionId } : {}),
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
      ...(input.platformSource !== undefined ? { platformSource: normalizePlatformSourceField(input.platformSource) } : {}),
      ...(input.metadata !== undefined ? { metadata: sanitizeSpoolValue(input.metadata) } : {}),
    };
  }

  buildEventPayload(input: ServerRecordEventRequest): Record<string, unknown> {
    return {
      projectId: input.projectId,
      sourceType: input.sourceType,
      eventType: input.eventType,
      occurredAtEpoch: input.occurredAtEpoch,
      ...(input.serverSessionId !== undefined ? { serverSessionId: input.serverSessionId } : {}),
      ...(input.contentSessionId !== undefined ? { contentSessionId: input.contentSessionId } : {}),
      ...(input.memorySessionId !== undefined ? { memorySessionId: input.memorySessionId } : {}),
      ...(input.platformSource !== undefined ? { platformSource: normalizePlatformSourceField(input.platformSource) } : {}),
      ...(input.payload !== undefined ? { payload: sanitizeSpoolValue(input.payload) } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
    };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options: ServerRequestOptions = {},
  ): Promise<T> {
    if (!this.apiKey || !this.apiKey.trim()) {
      throw new ServerClientError(
        'missing_api_key',
        'Server API key is not configured (MEMINDEX_SERVER_API_KEY).',
      );
    }

    const hasBranch = typeof body === 'object' && body !== null && 'branch' in body;
    if (hasBranch && this.branchRejected) {
      const { branch: _omitted, ...rest } = body as Record<string, unknown>;
      body = rest;
    }

    const url = `${this.baseUrl}${path}`;
    const init: RequestInit = {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const transportFailure = (error: unknown): ServerClientError => {
      const message = error instanceof Error ? error.message : String(error);
      const isTimeout = /timed out|timeout/i.test(message)
        || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'));
      return new ServerClientError(
        isTimeout ? 'timeout' : 'transport',
        `Server ${method} ${path} failed: ${message}`,
        { cause: error },
      );
    };
    let response: Response;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const deadline = Date.now() + timeoutMs;
    try {
      response = await fetchWithTimeout(url, init, timeoutMs);
    } catch (error: unknown) {
      throw transportFailure(error);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      // An older server that validates strictly refuses the branch field. Drop it for this
      // client from now on and retry once, so branch names never break hosting.
      if (hasBranch && !this.branchRejected && (response.status === 400 || response.status === 422) && refusesBranchField(text)) {
        this.branchRejected = true;
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw new ServerClientError('timeout', `Server ${method} ${path} timed out before retry`);
        return this.request<T>(method, path, body, { ...options, timeoutMs: remainingMs });
      }
      throw new ServerClientError(
        'http_error',
        `Server ${method} ${path} returned ${response.status}: ${truncate(text, 200)}`,
        { status: response.status },
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error: unknown) {
      throw transportFailure(error);
    }
    if (!text || text.length === 0) {
      return {} as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new ServerClientError(
        'invalid_response',
        `Server ${method} ${path} returned non-JSON response`,
        { cause: err },
      );
    }
  }
}

/** True only when the server says the `branch` field itself is not accepted, not when it dislikes a branch value. */
function refusesBranchField(text: string): boolean {
  return /unrecogni[sz]ed key[^]*\bbranch\b|\bbranch\b[^]*\b(unrecogni[sz]ed|unknown (field|key|property)|not allowed|unsupported|not supported)\b|additional propert[^]*\bbranch\b/i.test(text);
}

export function isServerClientError(error: unknown): error is ServerClientError {
  return error instanceof ServerClientError;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function normalizePlatformSourceField(value: string | null): string | null {
  return typeof value === 'string' ? normalizePlatformSource(value) : null;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${retainTextHeadTail(text, max, 0).head}…`;
}
