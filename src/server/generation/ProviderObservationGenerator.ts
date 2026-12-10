import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { logger } from '../../utils/logger.js';
import { PostgresAgentEventsRepository } from '../../storage/postgres/agent-events.js';
import type { PostgresAgentEvent } from '../../storage/postgres/agent-events.js';
import { eventBlockBytes } from './providers/shared/prompt-builder.js';
import { PostgresObservationGenerationJobRepository } from '../../storage/postgres/generation-jobs.js';
import { PostgresProjectsRepository } from '../../storage/postgres/projects.js';
import { PostgresAuthRepository } from '../../storage/postgres/auth.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import type { PostgresObservationGenerationJob } from '../../storage/postgres/generation-jobs.js';
import {
  assertServerGenerationJobPayload,
  ServerGenerationJobPayloadValidationError,
  type ServerGenerationJobPayload,
} from '../jobs/types.js';
import { SERVER_MAX_PAID_SENDS_PER_JOB, SERVER_MAX_RETRY_AFTER_MS, ServerClassifiedProviderError, serverPaidSendOutcomeOf } from './providers/shared/error-classification.js';
import type { ServerGenerationProvider, ServerGenerationResult } from './providers/shared/types.js';
import type { GenerationLedger, HoldReason } from './ledger.js';
import {
  markGenerationFailed,
  processGeneratedResponse,
  processSessionSummaryResponse,
  type ProcessGeneratedResponseOutcome,
} from './processGeneratedResponse.js';
import { PostgresServerSessionsRepository } from '../../storage/postgres/server-sessions.js';

export class ServerGenerationScopeViolationError extends UnrecoverableError {
  readonly reason: 'scope_mismatch' | 'revoked_key';
  constructor(reason: 'scope_mismatch' | 'revoked_key', message: string) {
    super(message);
    this.reason = reason;
    this.name = 'UnrecoverableError';
  }
}

export class ServerGenerationTerminalOutcomeError extends UnrecoverableError {
  readonly classification: 'parse_error' | 'empty_response';
  constructor(classification: 'parse_error' | 'empty_response', message: string) {
    super(message);
    this.classification = classification;
    this.name = 'UnrecoverableError';
  }
}

export interface ProviderObservationGeneratorOptions {
  pool: PostgresPool;
  provider: ServerGenerationProvider;
  workerId?: string;
  providerTimeoutMs?: number;
  /** Where cost and note counts go. Without one, nothing is counted. */
  ledger?: GenerationLedger | undefined;
}

export const DEFAULT_PROVIDER_GENERATE_TIMEOUT_MS = 600_000;


const SUMMARY_INPUT_BUDGET_BYTES = Number.parseInt(
  process.env.MEMINDEX_SUMMARY_INPUT_BUDGET_BYTES ?? '',
  10,
) || 600_000;

function promptFootprint(event: unknown): number {
  return eventBlockBytes(event as PostgresAgentEvent);
}

export function capSummaryInput<T>(events: T[]): T[] {
  const size = (e: T): number => promptFootprint(e);
  let total = 0;
  for (const e of events) total += size(e);
  if (total <= SUMMARY_INPUT_BUDGET_BYTES) return events;

  const half = SUMMARY_INPUT_BUDGET_BYTES / 2;
  const head: T[] = [];
  let headBytes = 0;
  for (const e of events) {
    const s = size(e);
    if (headBytes + s > half) break;
    head.push(e);
    headBytes += s;
  }
  const tail: T[] = [];
  let tailBytes = 0;
  for (let i = events.length - 1; i >= head.length; i -= 1) {
    const e = events[i] as T;
    const s = size(e);
    if (tailBytes + s > SUMMARY_INPUT_BUDGET_BYTES - headBytes) break;
    tail.unshift(e);
    tailBytes += s;
  }
  return [...head, ...tail];
}

export class ProviderObservationGenerator {
  constructor(private readonly options: ProviderObservationGeneratorOptions) {}

  async process(
    job: Job<ServerGenerationJobPayload>,
    // The BullMQ worker's lock token for this delivery, which moving the job
    // to delayed needs.
    token?: string,
  ): Promise<{ jobId: string; status: 'completed' | 'superseded'; observationCount: number }> {
    const correlationId = `bullmq:${job.id ?? '?'}`;
    const payloadRequestId = (job.data as { request_id?: string | null } | undefined)?.request_id ?? null;

    let payload: ServerGenerationJobPayload;
    try {
      payload = assertServerGenerationJobPayload(job.data);
    } catch (error) {
      if (error instanceof ServerGenerationJobPayloadValidationError) {
        logger.error('SYSTEM', 'rejecting malformed job payload at execution', {
          correlationId,
          issues: error.issues,
        });
      } else {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error('SYSTEM', 'unexpected error validating job payload', { correlationId }, err);
      }
      throw error;
    }

    const candidate = await this.loadCanonicalOutbox(payload.generation_job_id);
    if (!candidate) {
      logger.info('SYSTEM', 'job row not found by id; nothing to do', {
        correlationId,
        generationJobId: payload.generation_job_id,
      });
      return { jobId: payload.generation_job_id, status: 'completed', observationCount: 0 };
    }
    if (candidate.teamId !== payload.team_id || candidate.projectId !== payload.project_id) {
      const violation = new ServerGenerationScopeViolationError(
        'scope_mismatch',
        `BullMQ payload team/project does not match outbox row (jobId=${payload.generation_job_id})`,
      );
      await this.auditScopeViolation(payload, candidate, violation, correlationId);
      await markGenerationFailed({
        pool: this.options.pool,
        job: candidate,
        reason: violation.message,
        classification: 'scope_mismatch',
        retryable: false,
        ...(this.options.workerId !== undefined ? { workerId: this.options.workerId } : {}),
      });
      throw violation;
    }

    if (payload.api_key_id) {
      const revoked = await this.isApiKeyRevoked(payload.api_key_id);
      if (revoked) {
        const violation = new ServerGenerationScopeViolationError(
          'revoked_key',
          `api key ${payload.api_key_id} is revoked; refusing to generate for outbox ${candidate.id}`,
        );
        await this.auditRevokedKey(payload, candidate, violation, correlationId);
        await markGenerationFailed({
          pool: this.options.pool,
          job: candidate,
          reason: violation.message,
          classification: 'revoked_key',
          retryable: false,
          ...(this.options.workerId !== undefined ? { workerId: this.options.workerId } : {}),
        });
        throw violation;
      }
    }

    // Before the job is locked, so its attempts are never used up by a wait, and before the provider is paid.
    // The BullMQ job completes: the outbox row stays queued and is put back in the queue when the team may generate again.
    if (candidate.status === 'queued' && await this.holdIfNotAllowed(candidate, correlationId)) {
      return { jobId: candidate.id, status: 'completed', observationCount: 0 };
    }

    const fresh = await this.lockOutbox(payload.generation_job_id, payload.team_id, payload.project_id);
    if (!fresh) {
      logger.info('SYSTEM', 'job no longer exists or is in terminal status; nothing to do', {
        correlationId,
        generationJobId: payload.generation_job_id,
      });
      return { jobId: payload.generation_job_id, status: 'completed', observationCount: 0 };
    }

    logger.info('SYSTEM', `[generation] job locked for processing`, {
      correlationId,
      jobId: fresh.id,
      bullmqJobId: job.id ?? null,
      requestId: payloadRequestId,
      sourceType: fresh.sourceType,
      attempt: fresh.attempts,
    });
    await this.auditEvent({
      teamId: fresh.teamId,
      projectId: fresh.projectId,
      apiKeyId: payload.api_key_id,
      actorId: payload.actor_id,
      action: 'generation_job.processing',
      resourceId: fresh.id,
      details: {
        sourceType: fresh.sourceType,
        sourceId: fresh.sourceId,
        sourceAdapter: payload.source_adapter,
        attempt: fresh.attempts,
        correlationId,
        requestId: payloadRequestId,
      },
    });

    try {
      return await this.generateAndPersist(job, payload, fresh, correlationId, payloadRequestId);
    } catch (error) {
      if (!(error instanceof ServerGenerationTerminalOutcomeError)) {
        const classified = error instanceof ServerClassifiedProviderError ? error : null;
        const paidSendOutcome = classified ? serverPaidSendOutcomeOf(classified) : null;
        const retryable = paidSendOutcome === 'refused_before_work'
          || (paidSendOutcome === 'ambiguous' && fresh.attempts < SERVER_MAX_PAID_SENDS_PER_JOB);
        if (paidSendOutcome === 'ambiguous') {
          logger.warn('SYSTEM', '[generation] provider call ended ambiguously; it may have been billed', {
            correlationId,
            jobId: fresh.id,
            attempt: fresh.attempts,
            maxPaidSends: SERVER_MAX_PAID_SENDS_PER_JOB,
            resent: retryable,
          });
        }
        const retryAfterDelayMs = classified?.retryAfterMs !== undefined
          ? Math.min(classified.retryAfterMs, SERVER_MAX_RETRY_AFTER_MS)
          : undefined;
        const movedTo = await markGenerationFailed({
          pool: this.options.pool,
          job: fresh,
          expectedAttempt: fresh,
          reason: error instanceof Error ? error.message : String(error),
          classification: classified?.kind ?? 'unknown',
          retryable,
          ...(retryAfterDelayMs !== undefined ? { retryDelayMs: retryAfterDelayMs } : {}),
          ...(this.options.workerId !== undefined ? { workerId: this.options.workerId } : {}),
        });
        // A redelivery of a terminal row returns normally and would make
        // BullMQ report the failed job as completed instead.
        if (movedTo === 'failed') {
          if (!(error instanceof Error)) throw new UnrecoverableError(String(error));
          // BullMQ also recognizes this name as unrecoverable. Keep the original
          // error instance, classification, cause, and stack for callers.
          try { error.name = 'UnrecoverableError'; } catch { /* read-only name */ }
          if (error.name !== 'UnrecoverableError') {
            // The provider's error cannot be renamed; wrap it so the job
            // still fails without retries.
            const unrecoverable = new UnrecoverableError(error.message);
            (unrecoverable as Error & { cause?: unknown }).cause = error;
            if (error.stack) unrecoverable.stack = error.stack;
            throw unrecoverable;
          }
        }
        // A rate limit can say when the provider takes requests again. The
        // queue's own backoff (5s, then 10s) does not read that, so a wait
        // longer than 15s spent every attempt inside the window. Delay the
        // job by the wait asked for; DelayedError tells BullMQ it was moved.
        if (movedTo === 'queued' && retryAfterDelayMs !== undefined) {
          await job.moveToDelayed(Date.now() + retryAfterDelayMs, token);
          throw new DelayedError(`${classified!.message}; retrying in ${retryAfterDelayMs}ms`);
        }
      }
      throw error;
    }
  }

  private async generateAndPersist(
    job: Job<ServerGenerationJobPayload>,
    payload: ServerGenerationJobPayload,
    fresh: PostgresObservationGenerationJob,
    correlationId: string,
    payloadRequestId: string | null,
  ): Promise<{ jobId: string; status: 'completed' | 'superseded'; observationCount: number }> {
    const events = await this.loadEvents(fresh, payload);
    const project = await this.loadProject(fresh);

    const timeoutMs = this.options.providerTimeoutMs ?? DEFAULT_PROVIDER_GENERATE_TIMEOUT_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    let result: ServerGenerationResult;
    try {
      result = await this.options.provider.generate({
        job: fresh,
        events,
        project: {
          projectId: fresh.projectId,
          teamId: fresh.teamId,
          serverSessionId: fresh.serverSessionId,
          projectName: project?.name ?? null,
        },
      }, signal);
    } catch (error) {
      if (signal.aborted) {
        throw new ServerClassifiedProviderError(
          `${this.options.provider.providerLabel} request timed out after ${timeoutMs}ms`,
          { kind: 'transient', paidSendOutcome: 'ambiguous', cause: error },
        );
      }
      throw error;
    }

    await this.recordCost(fresh, result);

    const persistInput = {
      pool: this.options.pool,
      job: fresh,
      inputEventCount: events.length,
      rawText: result.rawText,
      modelId: result.modelId,
      providerLabel: result.providerLabel,
      tokensUsed: result.tokensUsed,
      apiKeyId: payload.api_key_id,
      actorId: payload.actor_id,
      sourceAdapter: payload.source_adapter,
      ...(this.options.workerId !== undefined ? { workerId: this.options.workerId } : {}),
      ...(this.options.ledger ? { ledger: this.options.ledger } : {}),
    };
    const outcome: ProcessGeneratedResponseOutcome = fresh.sourceType === 'session_summary'
      ? await processSessionSummaryResponse(persistInput)
      : await processGeneratedResponse(persistInput);

    if (outcome.kind === 'parse_error' || outcome.kind === 'empty_response') {
      await markGenerationFailed({
        pool: this.options.pool,
        job: fresh,
        expectedAttempt: fresh,
        reason: outcome.reason,
        classification: outcome.kind,
        retryable: false,
        ...(this.options.workerId !== undefined ? { workerId: this.options.workerId } : {}),
      });
      throw new ServerGenerationTerminalOutcomeError(
        outcome.kind,
        outcome.kind === 'empty_response'
          ? `generation empty response: ${outcome.reason}`
          : `generation parse error: ${outcome.reason}`,
      );
    }

    if (outcome.kind === 'superseded') {
      return { jobId: outcome.jobId, status: 'superseded', observationCount: 0 };
    }

    logger.info('SYSTEM', 'generation completed', {
      correlationId,
      jobId: outcome.jobId,
      bullmqJobId: job.id ?? null,
      requestId: payloadRequestId,
      observationCount: outcome.observations.length,
      privateContentDetected: outcome.privateContentDetected,
    });

    return {
      jobId: outcome.jobId,
      status: 'completed',
      observationCount: outcome.observations.length,
    };
  }

  private async holdIfNotAllowed(job: PostgresObservationGenerationJob, correlationId: string): Promise<boolean> {
    const ledger = this.options.ledger;
    if (!ledger?.holdReason) return false;
    let reason: HoldReason | null;
    try {
      reason = await ledger.holdReason(this.options.pool, job.teamId);
    } catch (error) {
      logger.warn('SYSTEM', 'generation allowance could not be read; holding the job', {
        correlationId,
        jobId: job.id,
        error: error instanceof Error ? error.message : String(error),
      });
      reason = 'unreadable';
    }
    if (!reason) return false;
    await ledger.hold?.(this.options.pool, job.id, reason);
    logger.info('SYSTEM', '[generation] job held; the provider was not called', { correlationId, jobId: job.id, reason });
    return true;
  }

  /**
   * The provider has been paid by now, whatever it answered, so the cost is
   * written before the answer is looked at. A ledger that cannot be written
   * costs us a line in the log, not the note.
   */
  private async recordCost(job: PostgresObservationGenerationJob, result: ServerGenerationResult): Promise<void> {
    const ledger = this.options.ledger;
    if (!ledger) return;
    const usage = result.usage;
    try {
      await ledger.recordCost(this.options.pool, {
        jobId: job.id,
        attempt: job.attempts,
        teamId: job.teamId,
        sourceType: job.sourceType,
        provider: result.providerLabel,
        model: result.modelId ?? null,
        generationId: usage?.generationId ?? null,
        promptTokens: usage?.promptTokens ?? null,
        completionTokens: usage?.completionTokens ?? null,
        cachedTokens: usage?.cachedTokens ?? null,
        reasoningTokens: usage?.reasoningTokens ?? null,
        costMicro: usage?.costUsd === undefined ? null : Math.round(usage.costUsd * 1_000_000),
      });
    } catch (error) {
      logger.warn('SYSTEM', 'generation cost was not recorded', {
        jobId: job.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async loadCanonicalOutbox(jobId: string): Promise<PostgresObservationGenerationJob | null> {
    const result = await this.options.pool.query<{
      id: string;
      project_id: string;
      team_id: string;
      agent_event_id: string | null;
      source_type: 'agent_event' | 'session_summary' | 'observation_reindex';
      source_id: string;
      server_session_id: string | null;
      job_type: string;
      status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
      idempotency_key: string;
      bullmq_job_id: string | null;
      attempts: number;
      max_attempts: number;
      next_attempt_at: Date | null;
      locked_at: Date | null;
      locked_by: string | null;
      completed_at: Date | null;
      failed_at: Date | null;
      cancelled_at: Date | null;
      last_error: unknown;
      payload: unknown;
      created_at: Date;
      updated_at: Date;
    }>(
      'SELECT * FROM observation_generation_jobs WHERE id = $1',
      [jobId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      teamId: row.team_id,
      agentEventId: row.agent_event_id,
      sourceType: row.source_type,
      sourceId: row.source_id,
      serverSessionId: row.server_session_id,
      jobType: row.job_type,
      status: row.status,
      idempotencyKey: row.idempotency_key,
      bullmqJobId: row.bullmq_job_id,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      nextAttemptAtEpoch: row.next_attempt_at?.getTime() ?? null,
      lockedAtEpoch: row.locked_at?.getTime() ?? null,
      lockedBy: row.locked_by,
      completedAtEpoch: row.completed_at?.getTime() ?? null,
      failedAtEpoch: row.failed_at?.getTime() ?? null,
      cancelledAtEpoch: row.cancelled_at?.getTime() ?? null,
      lastError: row.last_error && typeof row.last_error === 'object'
        ? (row.last_error as Record<string, unknown>)
        : null,
      payload: row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {},
      createdAtEpoch: row.created_at.getTime(),
      updatedAtEpoch: row.updated_at.getTime(),
    };
  }

  private async isApiKeyRevoked(apiKeyId: string): Promise<boolean> {
    const result = await this.options.pool.query<{ revoked_at: Date | null; expires_at: Date | null }>(
      'SELECT revoked_at, expires_at FROM api_keys WHERE id = $1',
      [apiKeyId],
    );
    const row = result.rows[0];
    if (!row) {
      return true;
    }
    if (row.revoked_at) return true;
    if (row.expires_at && row.expires_at.getTime() <= Date.now()) return true;
    return false;
  }

  private async auditScopeViolation(
    payload: ServerGenerationJobPayload,
    canonical: PostgresObservationGenerationJob,
    error: ServerGenerationScopeViolationError,
    correlationId: string,
  ): Promise<void> {
    logger.error('SYSTEM', 'BullMQ payload scope mismatch — refusing to generate', {
      correlationId,
      generationJobId: payload.generation_job_id,
      payloadTeamId: payload.team_id,
      payloadProjectId: payload.project_id,
      canonicalTeamId: canonical.teamId,
      canonicalProjectId: canonical.projectId,
    });
    await this.auditEvent({
      teamId: canonical.teamId,
      projectId: canonical.projectId,
      apiKeyId: payload.api_key_id,
      actorId: payload.actor_id,
      action: 'generation_job.scope_violation',
      resourceId: canonical.id,
      details: {
        reason: 'scope_mismatch',
        message: error.message,
        payloadTeamId: payload.team_id,
        payloadProjectId: payload.project_id,
        canonicalTeamId: canonical.teamId,
        canonicalProjectId: canonical.projectId,
        sourceAdapter: payload.source_adapter,
        correlationId,
      },
    });
  }

  private async auditRevokedKey(
    payload: ServerGenerationJobPayload,
    canonical: PostgresObservationGenerationJob,
    error: ServerGenerationScopeViolationError,
    correlationId: string,
  ): Promise<void> {
    logger.warn('SYSTEM', 'api key revoked between enqueue and execute — refusing to generate', {
      correlationId,
      generationJobId: payload.generation_job_id,
      apiKeyId: payload.api_key_id,
    });
    await this.auditEvent({
      teamId: canonical.teamId,
      projectId: canonical.projectId,
      apiKeyId: payload.api_key_id,
      actorId: payload.actor_id,
      action: 'generation_job.revoked_key',
      resourceId: canonical.id,
      details: {
        reason: 'revoked_key',
        message: error.message,
        sourceAdapter: payload.source_adapter,
        correlationId,
      },
    });
  }

  private async auditEvent(input: {
    teamId: string | null;
    projectId: string | null;
    apiKeyId: string | null;
    actorId: string | null;
    action: string;
    resourceId: string | null;
    details?: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.insertAuditLog(input);
    } catch (auditError) {
      logger.warn('SYSTEM', 'audit_log insert failed in ProviderObservationGenerator', {
        action: input.action,
        error: auditError instanceof Error ? auditError.message : String(auditError),
      });
    }
  }

  private async insertAuditLog(input: {
    teamId: string | null;
    projectId: string | null;
    apiKeyId: string | null;
    actorId: string | null;
    action: string;
    resourceId: string | null;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const repo = new PostgresAuthRepository(this.options.pool);
    await repo.createAuditLog({
      teamId: input.teamId,
      projectId: input.projectId,
      actorId: input.actorId,
      apiKeyId: input.apiKeyId,
      action: input.action,
      resourceType: 'observation_generation_job',
      resourceId: input.resourceId,
      details: input.details ?? {},
    });
  }

  private async lockOutbox(
    jobId: string,
    teamId: string,
    projectId: string,
  ): Promise<PostgresObservationGenerationJob | null> {
    const repo = new PostgresObservationGenerationJobRepository(this.options.pool);
    const current = await repo.getByIdForScope({ id: jobId, projectId, teamId });
    if (!current) {
      return null;
    }
    if (current.status === 'completed' || current.status === 'cancelled' || current.status === 'failed') {
      return null;
    }
    if (current.status === 'processing') {
      logger.info('SYSTEM', 'generation job already in processing; skipping duplicate worker run', {
        jobId: current.id,
        lockedBy: current.lockedBy,
        lockedAtEpoch: current.lockedAtEpoch,
        attempts: current.attempts,
      });
      return null;
    }
    const transitioned = await repo.transitionStatus({
      id: current.id,
      projectId: current.projectId,
      teamId: current.teamId,
      status: 'processing',
      lockedBy: this.options.workerId ?? 'server-beta-worker',
    });
    return transitioned;
  }

  private async loadEvents(
    job: PostgresObservationGenerationJob,
    payload: ServerGenerationJobPayload,
  ): Promise<NonNullable<Awaited<ReturnType<PostgresAgentEventsRepository['getByIdForScope']>>>[]> {
    const repo = new PostgresAgentEventsRepository(this.options.pool);

    if (job.sourceType === 'session_summary') {
      if (!job.serverSessionId) return [];
      const sessions = new PostgresServerSessionsRepository(this.options.pool);
      const events = await sessions.listSessionEvents({
        serverSessionId: job.serverSessionId,
        projectId: job.projectId,
        teamId: job.teamId,
      });
      return capSummaryInput(events);
    }

    if (job.sourceType !== 'agent_event') {
      return [];
    }

    if (payload.kind === 'event') {
      const event = await repo.getByIdForScope({
        id: payload.agent_event_id,
        projectId: job.projectId,
        teamId: job.teamId,
      });
      return event ? [event] : [];
    }

    return [];
  }

  private async loadProject(job: PostgresObservationGenerationJob) {
    const repo = new PostgresProjectsRepository(this.options.pool);
    return await repo.getByIdForTeam(job.projectId, job.teamId);
  }
}
