export interface Observation {
  id: number;
  memory_session_id: string;
  content_session_id: string;
  project: string;
  merged_into_project?: string | null;
  platform_source: string;
  type: string;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  text: string | null;
  facts: string | null;
  concepts: string | null;
  files_read: string | null;
  files_modified: string | null;
  prompt_number: number | null;
  created_at: string;
  created_at_epoch: number;
}

export interface Summary {
  id: number;
  session_id: string;
  project: string;
  platform_source: string;
  request?: string;
  investigated?: string;
  learned?: string;
  completed?: string;
  next_steps?: string;
  notes?: string | null;
  created_at_epoch: number;
}

export interface UserPrompt {
  id: number;
  content_session_id: string;
  project: string;
  platform_source: string;
  prompt_number: number;
  prompt_text: string;
  created_at_epoch: number;
}

export interface SessionCatalogEntry {
  content_session_id: string;
  project: string;
  platform_source: string;
  custom_title: string | null;
  started_at_epoch: number;
  item_count: number;
}

export type FeedItem =
  | (Observation & { itemType: 'observation' })
  | (Summary & { itemType: 'summary' })
  | (UserPrompt & { itemType: 'prompt' });

export type FeedItemType = 'observation' | 'summary' | 'prompt';

export interface StreamEvent {
  type: 'initial_load' | 'new_observation' | 'new_summary' | 'new_prompt' | 'processing_status' | 'item_deleted' | 'session_deleted';
  observations?: Observation[];
  summaries?: Summary[];
  prompts?: UserPrompt[];
  projects?: string[];
  observation?: Observation;
  summary?: Summary;
  prompt?: UserPrompt;
  isProcessing?: boolean;
  queueDepth?: number;
  itemType?: FeedItemType;
  id?: number;
  /** session_deleted */
  platformSource?: string;
  contentSessionId?: string;
}

export interface ProjectCatalog {
  projects: string[];
  sources: string[];
  projectsBySource: Record<string, string[]>;
}

export interface Settings {
  AGENT_MEM_MODEL: string;
  AGENT_MEM_CONTEXT_OBSERVATIONS: string;
  AGENT_MEM_SESSION_START_INCLUDE_ALL_SOURCES?: string;
  AGENT_MEM_WORKER_PORT: string;
  AGENT_MEM_WORKER_HOST: string;

  AGENT_MEM_PROVIDER?: string;
  AGENT_MEM_CLAUDE_AUTH_METHOD?: string;
  AGENT_MEM_CODEX_MODEL?: string;
  AGENT_MEM_GEMINI_API_KEY?: string;
  AGENT_MEM_GEMINI_API_KEYS?: string;
  AGENT_MEM_GEMINI_MODEL?: string;  
  AGENT_MEM_GEMINI_RATE_LIMITING_ENABLED?: string;  
  AGENT_MEM_OPENROUTER_API_KEY?: string;
  AGENT_MEM_OPENROUTER_API_KEYS?: string;
  AGENT_MEM_OPENROUTER_BASE_URL?: string;
  AGENT_MEM_OPENROUTER_MODEL?: string;
  AGENT_MEM_OPENROUTER_SITE_URL?: string;
  AGENT_MEM_OPENROUTER_APP_NAME?: string;
  AGENT_MEM_OPENROUTER_REASONING_EFFORT?: string;
  AGENT_MEM_OPENAI_COMPAT_PRESET?: string;
  AGENT_MEM_OPENAI_COMPAT_API_KEY?: string;
  AGENT_MEM_OPENAI_COMPAT_API_KEYS?: string;
  AGENT_MEM_OPENAI_COMPAT_BASE_URL?: string;
  AGENT_MEM_OPENAI_COMPAT_MODEL?: string;
  AGENT_MEM_QUOTA_FALLBACK_PROVIDER?: string;
  AGENT_MEM_QUOTA_FALLBACK_MODEL?: string;

  AGENT_MEM_CONTEXT_SHOW_READ_TOKENS?: string;
  AGENT_MEM_CONTEXT_SHOW_WORK_TOKENS?: string;
  AGENT_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT?: string;
  AGENT_MEM_CONTEXT_SHOW_SAVINGS_PERCENT?: string;

  AGENT_MEM_CONTEXT_FULL_COUNT?: string;
  AGENT_MEM_CONTEXT_FULL_FIELD?: string;
  AGENT_MEM_CONTEXT_SESSION_COUNT?: string;

  AGENT_MEM_CONTEXT_SHOW_LAST_SUMMARY?: string;
  AGENT_MEM_CONTEXT_SHOW_LAST_MESSAGE?: string;
  AGENT_MEM_FILE_READ_GATE_ENABLED?: string;

  /** File/env only — shown read-only. Not written via POST /api/settings. */
  CLAUDE_CODE_PATH?: string;
}
