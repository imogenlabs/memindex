import { parseAgentXml, type ParsedObservation, type ParsedSummary } from '../../sdk/parser.js';
import { logger } from '../../utils/logger.js';
import {
  PostgresObservationRepository,
  PostgresObservationSourcesRepository,
  type PostgresObservation,
} from '../../storage/postgres/observations.js';
import {
  PostgresObservationGenerationJobEventsRepository,
  PostgresObservationGenerationJobRepository,
  type PostgresObservationGenerationJob,
} from '../../storage/postgres/generation-jobs.js';
import { PostgresAuthRepository } from '../../storage/postgres/auth.js';
import { PostgresUsageRepository } from '../../storage/postgres/usage.js';
import {
  withPostgresTransaction,
  type PostgresPool,
  type PostgresPoolClient,
} from '../../storage/postgres/pool.js';
import { normalizeBranch } from '../../shared/branch-name.js';
import { EmptyMemoryContentError } from '../../storage/postgres/content-privacy.js';
import type { GenerationLedger, NotesWritten } from './ledger.js';

export type ProcessGeneratedResponseOutcome =
  | {
      kind: 'completed';
      jobId: string;
      observations: PostgresObservation[];
      privateContentDetected: boolean;
    }
  | { kind: 'superseded'; jobId: string }
  | { kind: 'parse_error'; jobId: string; reason: string }
  | { kind: 'empty_response'; jobId: string; reason: string };

export interface ProcessGeneratedResponseInput {
  pool: PostgresPool;
  inputEventCount?: number;
  job: PostgresObservationGenerationJob;
  rawText: string;
  modelId?: string;
  providerLabel: string;
  workerId?: string;
  apiKeyId?: string | null;
  actorId?: string | null;
  sourceAdapter?: string | null;
  tokensUsed?: number;
  /** Counts the notes this call writes, inside the transaction that writes them. */
  ledger?: GenerationLedger;
}

export async function processGeneratedResponse(
  input: ProcessGeneratedResponseInput,
): Promise<ProcessGeneratedResponseOutcome> {
  const { job, rawText } = input;

  if (!rawText.trim()) {
    return { kind: 'empty_response', jobId: job.id, reason: 'provider returned empty content' };
  }

  const parsed = parseAgentXml(rawText, job.id);
  if (!parsed.valid) {
    return { kind: 'parse_error', jobId: job.id, reason: 'parser rejected response' };
  }

  const observationsToWrite = parsed.observations ?? [];
  const skipped = parsed.summary?.skipped === true;
  const privateContentDetected = skipped || observationsToWrite.length === 0;

  return persistGeneratedObservations(
    input,
    observationsToWrite.map(observation => ({
      kind: observation.type ?? 'observation',
      content: renderObservationContent(observation),
      metadata: {
        title: observation.title,
        subtitle: observation.subtitle,
        facts: observation.facts,
        narrative: observation.narrative,
        concepts: observation.concepts,
        files_read: observation.files_read,
        files_modified: observation.files_modified,
        ...(input.tokensUsed && input.tokensUsed > 0 ? { discoveryTokens: input.tokensUsed } : {}),
      },
    })),
    privateContentDetected,
  );
}

export interface MarkGenerationFailedInput {
  pool: PostgresPool;
  job: PostgresObservationGenerationJob;
  reason: string;
  classification?: string;
  retryable: boolean;
  retryDelayMs?: number;
  workerId?: string;
  /** Required after claiming; absent for pre-claim guards. */
  expectedAttempt?: PostgresObservationGenerationJob;
}

/** Returns the persisted status, or null when this attempt no longer owns the row. */
export async function markGenerationFailed(input: MarkGenerationFailedInput): Promise<'queued' | 'failed' | null> {
  return await withPostgresTransaction(input.pool, async (client) => {
    const jobsRepo = new PostgresObservationGenerationJobRepository(client);
    const eventsLogRepo = new PostgresObservationGenerationJobEventsRepository(client);

    const fresh = await jobsRepo.getByIdForScopeForUpdate({
      id: input.job.id,
      projectId: input.job.projectId,
      teamId: input.job.teamId,
    });
    if (!fresh || fresh.status === 'completed' || fresh.status === 'cancelled') {
      return null;
    }

    if (input.expectedAttempt && !ownsProcessingAttempt(fresh, input.expectedAttempt)) {
      return null;
    }

    const canRetry = input.retryable && fresh.attempts < fresh.maxAttempts;
    const target = canRetry ? 'queued' : 'failed';

    await jobsRepo.transitionStatus({
      id: fresh.id,
      projectId: fresh.projectId,
      teamId: fresh.teamId,
      status: target,
      lastError: { reason: input.reason, classification: input.classification ?? null },
      ...(canRetry ? { nextAttemptAt: new Date(Date.now() + (input.retryDelayMs ?? retryDelayMs(fresh.attempts))) } : {}),
    });

    await eventsLogRepo.append({
      generationJobId: fresh.id,
      projectId: fresh.projectId,
      teamId: fresh.teamId,
      eventType: canRetry ? 'retry_scheduled' : 'failed',
      statusAfter: target,
      attempt: fresh.attempts,
      details: {
        reason: input.reason,
        classification: input.classification ?? null,
        workerId: input.workerId ?? null,
      },
    });
    return target;
  });
}

export async function processSessionSummaryResponse(
  input: ProcessGeneratedResponseInput,
): Promise<ProcessGeneratedResponseOutcome> {
  const { job, rawText } = input;

  if (job.sourceType !== 'session_summary') {
    return { kind: 'parse_error', jobId: job.id, reason: 'session summary processor invoked on non-summary job' };
  }

  if (!rawText.trim()) {
    return { kind: 'empty_response', jobId: job.id, reason: 'provider returned empty content' };
  }

  const parsed = parseAgentXml(rawText, job.id);
  if (!parsed.valid) {
    return { kind: 'parse_error', jobId: job.id, reason: 'parser rejected summary response' };
  }

  const summary = parsed.summary ?? null;
  const skipped = summary?.skipped === true;

  const fallbackObservations = !summary && !skipped ? parsed.observations : [];
  const summaryContent = summary
    ? renderSummaryContent(summary)
    : fallbackObservations.map(o => renderObservationContent(o)).join('\n\n');

  const privateContentDetected = skipped || summaryContent.trim().length === 0;
  const skipReason = skipped
    ? (summary?.skip_reason ?? 'model_skipped')
    : summaryContent.trim().length === 0
      ? 'rendered_empty'
      : null;

  const rendered: RenderedObservation[] = privateContentDetected
    ? []
    : [{
        kind: 'summary',
        content: summaryContent,
        metadata: {
          request: summary?.request ?? null,
          investigated: summary?.investigated ?? null,
          learned: summary?.learned ?? null,
          completed: summary?.completed ?? null,
          next_steps: summary?.next_steps ?? null,
          notes: summary?.notes ?? null,
        },
      }];

  return persistGeneratedObservations(input, rendered, privateContentDetected, skipReason);
}

interface RenderedObservation {
  kind: string;
  content: string;
  metadata: Record<string, unknown>;
}

function ownsProcessingAttempt(
  current: PostgresObservationGenerationJob,
  expected: PostgresObservationGenerationJob,
): boolean {
  // Operator retry may reuse both the attempt number and worker. Preserve
  // microseconds so two leases within the same millisecond remain distinct.
  return current.status === 'processing'
    && expected.status === 'processing'
    && expected.lockedAtToken != null
    && current.lockedAtToken === expected.lockedAtToken
    && current.lockedBy === expected.lockedBy
    && current.attempts === expected.attempts;
}

async function persistGeneratedObservations(
  input: ProcessGeneratedResponseInput,
  rendered: RenderedObservation[],
  privateContentDetected: boolean,
  skipReason: string | null = null,
): Promise<ProcessGeneratedResponseOutcome> {
  const { job } = input;

  let completedNow = false;
  const outcome = await withPostgresTransaction<ProcessGeneratedResponseOutcome>(input.pool, async (client) => {
    const obsRepo = new PostgresObservationRepository(client);
    const sourcesRepo = new PostgresObservationSourcesRepository(client);
    const jobsRepo = new PostgresObservationGenerationJobRepository(client);
    const eventsLogRepo = new PostgresObservationGenerationJobEventsRepository(client);
    const auditRepo = new PostgresAuthRepository(client);

    const fresh = await jobsRepo.getByIdForScopeForUpdate({
      id: job.id,
      projectId: job.projectId,
      teamId: job.teamId,
    });
    if (!fresh) {
      throw new Error(`generation job ${job.id} not found in scope`);
    }
    if (fresh.status === 'completed' || fresh.status === 'cancelled' || fresh.status === 'failed') {
      logger.info('SYSTEM', 'generation job already in terminal status; skipping persistence', {
        jobId: fresh.id,
        status: fresh.status,
      });
      return {
        kind: 'completed' as const,
        jobId: fresh.id,
        observations: [],
        privateContentDetected,
      };
    }

    if (!ownsProcessingAttempt(fresh, job)) {
      logger.info('SYSTEM', 'generation attempt superseded; discarding response', { jobId: job.id });
      return { kind: 'superseded', jobId: job.id };
    }

    const sessionProject = await fetchSessionProject(client, fresh.serverSessionId, fresh.id);
    const branch = await fetchNoteBranch(client, fresh);

    const persisted: PostgresObservation[] = [];
    for (let index = 0; index < rendered.length; index++) {
      const { kind, content, metadata } = rendered[index]!;
      if (!content || content.trim().length === 0) {
        continue;
      }

      let observation: PostgresObservation;
      try {
        observation = await obsRepo.create({
          projectId: fresh.projectId,
          teamId: fresh.teamId,
          serverSessionId: fresh.serverSessionId,
          kind,
          content,
          parsedObservationIndex: index,
          metadata: {
            ...metadata,
            project: sessionProject,
            ...(branch ? { branch } : {}),
            provider: input.providerLabel,
            model: input.modelId ?? null,
          },
          createdByJobId: fresh.id,
        });
      } catch (error) {
        if (error instanceof EmptyMemoryContentError) continue;
        throw error;
      }
      persisted.push(observation);

      await sourcesRepo.addSource({
        observationId: observation.id,
        projectId: fresh.projectId,
        teamId: fresh.teamId,
        sourceType: fresh.sourceType,
        sourceId: fresh.sourceId,
        agentEventId: fresh.agentEventId ?? null,
        generationJobId: fresh.id,
        metadata: {
          provider: input.providerLabel,
          parsedObservationIndex: index,
          source_adapter: input.sourceAdapter ?? null,
          actor_id: input.actorId ?? null,
          api_key_id: input.apiKeyId ?? null,
        },
      });

      const observationAuditEntry = {
        teamId: fresh.teamId,
        projectId: fresh.projectId,
        actorId: input.actorId ?? null,
        apiKeyId: input.apiKeyId ?? null,
        action: 'observation.created',
        resourceType: 'observation',
        resourceId: observation.id,
        details: {
          generationJobId: fresh.id,
          sourceType: fresh.sourceType,
          sourceId: fresh.sourceId,
          provider: input.providerLabel,
          model: input.modelId ?? null,
          sourceAdapter: input.sourceAdapter ?? null,
          parsedObservationIndex: index,
          kind,
        },
      };
      await client.query('SAVEPOINT observation_created_audit');
      try {
        await auditRepo.createAuditLog(observationAuditEntry);
        await client.query('RELEASE SAVEPOINT observation_created_audit');
      } catch (auditError) {
        await client.query('ROLLBACK TO SAVEPOINT observation_created_audit');
        await client.query('RELEASE SAVEPOINT observation_created_audit');
        logger.warn('SYSTEM', 'audit_log observation.created insert failed', {
          observationId: observation.id,
          error: auditError instanceof Error ? auditError.message : String(auditError),
        });
      }
    }

    await countNotesSafely(client, input.ledger, {
      jobId: fresh.id,
      // The attempt that made these notes, which is the one whose cost was recorded.
      attempt: job.attempts,
      teamId: fresh.teamId,
      notes: persisted.length,
    });

    await jobsRepo.transitionStatus({
      id: fresh.id,
      projectId: fresh.projectId,
      teamId: fresh.teamId,
      status: 'completed',
    });
    await eventsLogRepo.append({
      generationJobId: fresh.id,
      projectId: fresh.projectId,
      teamId: fresh.teamId,
      eventType: 'completed',
      statusAfter: 'completed',
      attempt: fresh.attempts,
      details: {
        provider: input.providerLabel,
        model: input.modelId ?? null,
        observationCount: persisted.length,
        privateContentDetected,
        inputEventCount: input.inputEventCount ?? null,
        skipReason,
        workerId: input.workerId ?? null,
        sourceType: fresh.sourceType,
      },
    });

    const jobCompletedAuditEntry = {
      teamId: fresh.teamId,
      projectId: fresh.projectId,
      actorId: input.actorId ?? null,
      apiKeyId: input.apiKeyId ?? null,
      action: 'generation_job.completed',
      resourceType: 'observation_generation_job',
      resourceId: fresh.id,
      details: {
        generationJobId: fresh.id,
        provider: input.providerLabel,
        model: input.modelId ?? null,
        observationCount: persisted.length,
        observationIds: persisted.map(o => o.id),
        sourceAdapter: input.sourceAdapter ?? null,
        sourceType: fresh.sourceType,
      },
    };
    await client.query('SAVEPOINT generation_completed_audit');
    try {
      await auditRepo.createAuditLog(jobCompletedAuditEntry);
      await client.query('RELEASE SAVEPOINT generation_completed_audit');
    } catch (auditError) {
      await client.query('ROLLBACK TO SAVEPOINT generation_completed_audit');
      await client.query('RELEASE SAVEPOINT generation_completed_audit');
      logger.warn('SYSTEM', 'audit log insert failed during generation', {
        jobId: fresh.id,
        error: auditError instanceof Error ? auditError.message : String(auditError),
      });
    }

    completedNow = true;
    return {
      kind: 'completed' as const,
      jobId: fresh.id,
      observations: persisted,
      privateContentDetected,
    };
  });
  // Terminal replays also return completed. Meter only the transaction that
  // changed the job, after commit so failed usage storage cannot lose notes.
  // The monthly token cap reads the `tokens` rows written here, so a cap counts
  // them even when general metering is off.
  const meteringOn = process.env.MEMINDEX_USAGE_METERING === '1';
  const tokenCapSet = Number(process.env.MEMINDEX_MONTHLY_TOKEN_CAP ?? '0') > 0;
  if (completedNow && outcome.kind === 'completed' && (meteringOn || tokenCapSet)) {
    try {
      await recordUsageMetering(input, meteringOn ? outcome.observations.length : 0);
    } catch (usageError) {
      logger.warn('SYSTEM', 'usage metering record failed (post-commit)', {
        jobId: input.job.id,
        error: usageError instanceof Error ? usageError.message : String(usageError),
      });
    }
  }
  return outcome;
}

/**
 * Same transaction as the notes: a rollback takes the count with it, and a job
 * already completed returned before this, so a redelivery counts nothing twice.
 * A ledger that cannot count (its tables are not there yet during an upgrade,
 * say) must not cost a customer notes that were already paid for, so a failed
 * count is taken back on its own and the notes are kept.
 */
async function countNotesSafely(
  client: PostgresPoolClient,
  ledger: GenerationLedger | undefined,
  written: NotesWritten,
): Promise<void> {
  if (!ledger) return;
  await client.query('SAVEPOINT generation_ledger');
  try {
    await ledger.countNotes(client, written);
    await client.query('RELEASE SAVEPOINT generation_ledger');
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT generation_ledger');
    logger.error('SYSTEM', 'SUPPORT: notes were written but could not be counted', {
      jobId: written.jobId,
      notes: written.notes,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function recordUsageMetering(
  input: ProcessGeneratedResponseInput,
  observationCount: number,
): Promise<void> {
  const usageRepo = new PostgresUsageRepository(input.pool);
  if (input.tokensUsed && input.tokensUsed > 0) {
    await usageRepo.record({
      teamId: input.job.teamId,
      projectId: input.job.projectId,
      kind: 'tokens',
      quantity: input.tokensUsed,
      metadata: { jobId: input.job.id, provider: input.providerLabel, model: input.modelId ?? null },
    });
  }
  if (observationCount > 0) {
    await usageRepo.record({
      teamId: input.job.teamId,
      projectId: input.job.projectId,
      kind: 'observation',
      quantity: observationCount,
      metadata: { jobId: input.job.id },
    });
  }
}

async function fetchNoteBranch(
  client: PostgresPoolClient,
  job: PostgresObservationGenerationJob,
): Promise<string | null> {
  if (job.agentEventId) {
    const own = await client.query<{ branch: string | null }>(
      `SELECT metadata->>'branch' AS branch FROM agent_events
       WHERE id = $1 AND project_id = $2 AND team_id = $3`,
      [job.agentEventId, job.projectId, job.teamId],
    );
    const branch = normalizeBranch(own.rows[0]?.branch);
    if (branch) return branch;
  }
  if (!job.serverSessionId) return null;
  const session = await client.query<{ branch: string | null }>(
    `SELECT metadata->>'branch' AS branch FROM server_sessions
     WHERE id = $1 AND project_id = $2 AND team_id = $3`,
    [job.serverSessionId, job.projectId, job.teamId],
  );
  const sessionBranch = normalizeBranch(session.rows[0]?.branch);
  if (sessionBranch) return sessionBranch;
  const latest = await client.query<{ branch: string | null }>(
    `SELECT metadata->>'branch' AS branch FROM agent_events
     WHERE server_session_id = $1 AND project_id = $2 AND team_id = $3
       AND COALESCE(metadata->>'branch', '') <> ''
     ORDER BY occurred_at DESC
     LIMIT 1`,
    [job.serverSessionId, job.projectId, job.teamId],
  );
  return normalizeBranch(latest.rows[0]?.branch);
}

async function fetchSessionProject(
  client: PostgresPoolClient,
  serverSessionId: string | null | undefined,
  jobId: string,
): Promise<string | null> {
  if (!serverSessionId) return null;
  const result = await client.query<{ project: string | null }>(
    `SELECT metadata->>'project' AS project FROM server_sessions WHERE id = $1`,
    [serverSessionId],
  );
  if (result.rows.length === 0) {
    logger.debug('SYSTEM', 'session row not found during project lookup; observation will have project: null', {
      jobId,
      serverSessionId,
    });
    return null;
  }
  return result.rows[0]?.project ?? null;
}

function renderSummaryContent(summary: ParsedSummary): string {
  const parts: string[] = [];
  if (summary.request) parts.push(`Request: ${summary.request}`);
  if (summary.investigated) parts.push(`Investigated: ${summary.investigated}`);
  if (summary.learned) parts.push(`Learned: ${summary.learned}`);
  if (summary.completed) parts.push(`Completed: ${summary.completed}`);
  if (summary.next_steps) parts.push(`Next steps: ${summary.next_steps}`);
  if (summary.notes) parts.push(`Notes: ${summary.notes}`);
  return parts.join('\n\n').trim();
}

function renderObservationContent(observation: ParsedObservation): string {
  const parts: string[] = [];
  if (observation.title) parts.push(observation.title);
  if (observation.subtitle) parts.push(observation.subtitle);
  if (observation.narrative) parts.push(observation.narrative);
  if (observation.facts && observation.facts.length > 0) {
    parts.push(observation.facts.map(f => `- ${f}`).join('\n'));
  }
  if (parts.length === 0 && observation.concepts && observation.concepts.length > 0) {
    parts.push(`Concepts: ${observation.concepts.join(', ')}`);
  }
  return parts.join('\n\n').trim();
}

function retryDelayMs(attempts: number): number {
  const base = 5000 * Math.pow(5, Math.max(0, attempts));
  return Math.min(base, 10 * 60 * 1000);
}
