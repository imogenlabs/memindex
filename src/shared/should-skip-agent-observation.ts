import { isSubagentEvent } from './subagent-predicate.js';

export type AgentSkipReason = 'subagent_observation' | 'agent_type_excluded';

export interface AgentSkipSettings {
  MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS: string;
  MEMINDEX_SKIP_AGENT_TYPES: string;
}

export type AgentSkipDecision =
  | { skip: false }
  | { skip: true; reason: AgentSkipReason };

const NO_SKIP: AgentSkipDecision = { skip: false };

export function parseSkipAgentTypes(raw: string | undefined | null): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map(t => t.trim())
      .filter(Boolean)
  );
}

export function shouldSkipAgentObservation(
  agentId: string | undefined | null,
  agentType: string | undefined | null,
  settings: AgentSkipSettings,
): AgentSkipDecision {
  if (!isSubagentEvent(agentId, agentType)) {
    return NO_SKIP;
  }

  if (settings.MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS === 'true') {
    return { skip: true, reason: 'subagent_observation' };
  }

  if (agentType && parseSkipAgentTypes(settings.MEMINDEX_SKIP_AGENT_TYPES).has(agentType)) {
    return { skip: true, reason: 'agent_type_excluded' };
  }

  return NO_SKIP;
}
