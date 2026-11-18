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
  /** What the provider reported for this call, when it reports it. */
  readonly usage?: ServerGenerationUsage;
}

export interface ServerGenerationUsage {
  /** The provider's own id for the call, to look it up again later. */
  readonly generationId?: string;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly cachedTokens?: number;
  readonly reasoningTokens?: number;
  /** Dollars, exactly as the provider charged for the call. */
  readonly costUsd?: number;
}

export interface ServerGenerationProvider {
  readonly providerLabel: 'claude' | 'gemini' | 'openrouter';
  generate(context: ServerGenerationContext, signal?: AbortSignal): Promise<ServerGenerationResult>;
}
