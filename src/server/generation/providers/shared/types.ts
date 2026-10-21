import type { PostgresAgentEvent } from '../../../../storage/postgres/agent-events.js';
import type { PostgresObservationGenerationJob } from '../../../../storage/postgres/generation-jobs.js';

export interface ServerGenerationContext {
  readonly job: PostgresObservationGenerationJob;
  readonly events: readonly PostgresAgentEvent[];
  readonly project: {
    readonly projectId: string;
    readonly teamId: string;
    readonly serverSessionId: string | null;
    readonly projectName?: string | null;
  };
}

export interface ServerGenerationResult {
  readonly rawText: string;
  readonly tokensUsed?: number;
  readonly providerLabel: string;
  readonly modelId?: string;
}

export interface ServerGenerationProvider {
  readonly providerLabel: 'claude' | 'gemini' | 'openrouter';
  generate(context: ServerGenerationContext, signal?: AbortSignal): Promise<ServerGenerationResult>;
}
