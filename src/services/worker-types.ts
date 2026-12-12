
import type { Response } from 'express';
import type { ClaudeCredentialIdentity } from '../shared/EnvManager.js';
import type { PaidSendBudget } from './worker/paid-send-budget.js';

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  framing?: boolean;
}

export interface ActiveSession {
  sessionDbId: number;
  contentSessionId: string;      
  memorySessionId: string | null; 
  project: string;
  platformSource: string;
  userPrompt: string;
  abortController: AbortController;
  generatorPromise: Promise<void> | null;
  lastPromptNumber: number;
  startTime: number;
  cumulativeInputTokens: number;   
  cumulativeOutputTokens: number;  
  earliestPendingTimestamp: number | null;  
  claimedMessageIds: number[];
  conversationHistory: ConversationMessage[];  
  currentProvider: 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible' | null;
  observerProfile?: string;
  /** The Claude credential identity read from .env when this request started. */
  observerCredential?: ClaudeCredentialIdentity;
  /** Why this Claude run could not read a usable login, fixed at spawn. */
  unusableClaudeLoginReason?: string | null;
  fallbackFrom?: 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible' | null;
  consecutiveRestarts: number;
  consecutiveInvalidOutputs: number;
  invalidOutputBatchKey?: string | null;
  consecutiveSchemaDrifts?: number;
  observerSchemaReminder?: boolean;
  consecutiveContextOverflows: number;
  overflowPausedUntilMs?: number;
  consecutiveResponseStalls?: number;
  stallResumesExhaustedAt?: number;
  consecutiveSdkStreamExits?: number;
  observerThinkingStripped?: boolean;
  consecutiveRateLimitResumes?: number;
  paidSendBudget?: PaidSendBudget;
  persistSummaryPaidSend?: (clientAttemptId: string, sent: boolean) => void;
  stallResumeTimer?: ReturnType<typeof setTimeout>;
  scheduledResumeTimer?: ReturnType<typeof setTimeout>;
  forceInit?: boolean;
  idleTimedOut?: boolean;  
  lastGeneratorActivity: number;
  modelOverride?: string;
  /**
   * Set when tier routing put this generator on MEMINDEX_TIER_SIMPLE_MODEL.
   * The model is fixed for the generator's lifetime, so it ends at the next
   * message that is not a simple-tool observation and a fresh one picks the
   * tier again (#4963).
   */
  simpleTierRun?: boolean;
  lastSummaryStored?: boolean;
  pendingAgentId?: string | null;
  pendingAgentType?: string | null;
  abortReason?: 'idle' | 'shutdown' | 'overflow' | 'restart-guard' | 'quota' | 'provider_switch' | string | null;
  pausedReason?: string | null;
  /** Change providers after the current request completes, before claiming another message. */
  providerSwitchPending?: boolean;
  authPausedCredential?: string;
  authPausedAt?: number;
  respawnTimer?: ReturnType<typeof setTimeout>;
  lastPromptSentAt?: number | null;
  lastUsage?: { input: number; output: number; costUsd?: number } | null;
  lastGeneratorSource?: string;
  lastModelId?: string;
  observedModel?: string;
  observedBilling?: string;
  endpointClass?: 'openrouter' | 'custom';
  observerContextWindowTokens?: number;
  lastContextTokens?: number;
  observerGenerationId?: string;
  lastFinishReason?: string | null;
  pendingCompressionEvent?: Record<string, unknown> | null;
  lastResultTotalCostUsd?: number | null;
  cumulativeCacheReadTokens?: number;
}

export interface PendingMessage {
  summaryJobKey?: string;
  type: 'observation' | 'summarize';
  tool_name?: string;
  tool_input?: any;
  tool_response?: any;
  prompt_number?: number;
  cwd?: string;
  last_assistant_message?: string;
  user_prompt?: string;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
}

export interface PendingMessageWithId extends PendingMessage {
  _persistentId: number;
  _originalTimestamp: number;
}

export interface ObservationData {
  tool_name: string;
  tool_input: any;
  tool_response: any;
  prompt_number: number;
  cwd?: string;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
}

export interface SSEEvent {
  type: string;
  timestamp?: number;
  [key: string]: any;
}

export type SSEClient = Response;

export interface PaginatedResult<T> {
  items: T[];
  hasMore: boolean;
  offset: number;
  limit: number;
}

export interface ViewerSettings {
  sidebarOpen: boolean;
  selectedProject: string | null;
  theme: 'light' | 'dark' | 'system';
}

export interface Observation {
  id: number;
  memory_session_id: string;
  content_session_id: string;
  project: string;
  merged_into_project: string | null;
  platform_source: string;
  type: string;
  title: string;
  subtitle: string | null;
  text: string | null;
  narrative: string | null;
  facts: string | null;
  concepts: string | null;
  files_read: string | null;
  files_modified: string | null;
  prompt_number: number;
  created_at: string;
  created_at_epoch: number;
}

export interface Summary {
  id: number;
  session_id: string; 
  project: string;
  merged_into_project?: string | null;
  platform_source: string;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  notes: string | null;
  created_at: string;
  created_at_epoch: number;
}

export interface UserPrompt {
  id: number;
  content_session_id: string;  
  project: string; 
  platform_source: string;
  prompt_number: number;
  prompt_text: string;
  created_at: string;
  created_at_epoch: number;
}

export interface DBSession {
  id: number;
  content_session_id: string;    
  project: string;
  platform_source: string;
  user_prompt: string;
  memory_session_id: string | null;  
  status: 'active' | 'completed' | 'failed';
  started_at: string;
  started_at_epoch: number;
  completed_at: string | null;
  completed_at_epoch: number | null;
}

export type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
