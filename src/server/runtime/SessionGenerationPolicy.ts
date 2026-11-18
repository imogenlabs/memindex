import type { GenerateSessionSummaryJob } from '../jobs/types.js';
import { buildServerJobId } from '../jobs/job-id.js';

export interface BuildSummaryJobInput {
  serverSessionId: string;
  teamId: string;
  projectId: string;
  generationJobId: string;
  apiKeyId?: string | null;
  actorId?: string | null;
  sourceAdapter?: string | null;
  requestId?: string | null;
}

export function buildSummaryJobId(input: {
  serverSessionId: string;
  teamId: string;
  projectId: string;
}): string {
  return buildServerJobId({
    kind: 'summary',
    team_id: input.teamId,
    project_id: input.projectId,
    source_type: 'session_summary',
    source_id: input.serverSessionId,
  });
}

export function buildSummaryJobPayload(input: BuildSummaryJobInput): GenerateSessionSummaryJob {
  return {
    kind: 'summary',
    team_id: input.teamId,
    project_id: input.projectId,
    source_type: 'session_summary',
    source_id: input.serverSessionId,
    generation_job_id: input.generationJobId,
    server_session_id: input.serverSessionId,
    api_key_id: input.apiKeyId ?? null,
    actor_id: input.actorId ?? null,
    source_adapter: input.sourceAdapter ?? 'api',
    request_id: input.requestId ?? null,
  };
}
