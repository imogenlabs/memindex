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
  merged_into_project?: string | null;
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
  /** Filter project when the worker included this session through a whole-project merge. */
  merged_into_project?: string;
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
  type: 'initial_load' | 'new_observation' | 'new_summary' | 'new_prompt' | 'processing_status' | 'item_deleted' | 'session_deleted' | 'sync_status' | 'data_changed';
  /** Missing fields mean every memory kind/project may have changed. */
  kinds?: string[];
  sync?: import('./utils/sync-presentation').SyncStatusForDisplay;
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
  platformSource?: string;
  contentSessionId?: string;
}

export interface ProjectCatalog {
  projects: string[];
  sources: string[];
  projectsBySource: Record<string, string[]>;
}

export interface Settings {
  MEMINDEX_MODEL: string;
  MEMINDEX_CONTEXT_OBSERVATIONS: string;
  MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES?: string;
  MEMINDEX_WORKER_PORT: string;
  MEMINDEX_WORKER_HOST: string;

  MEMINDEX_PROVIDER?: string;
  MEMINDEX_CLAUDE_AUTH_METHOD?: string;
  MEMINDEX_CODEX_MODEL?: string;
  MEMINDEX_GEMINI_API_KEY?: string;
  MEMINDEX_GEMINI_API_KEYS?: string;
  MEMINDEX_GEMINI_MODEL?: string;  
  MEMINDEX_GEMINI_RATE_LIMITING_ENABLED?: string;  
  MEMINDEX_OPENROUTER_API_KEY?: string;
  MEMINDEX_OPENROUTER_API_KEYS?: string;
  MEMINDEX_OPENROUTER_BASE_URL?: string;
  MEMINDEX_OPENROUTER_MODEL?: string;
  MEMINDEX_OPENROUTER_SITE_URL?: string;
  MEMINDEX_OPENROUTER_APP_NAME?: string;
  MEMINDEX_OPENROUTER_REASONING_EFFORT?: string;
  MEMINDEX_OPENAI_COMPAT_PRESET?: string;
  MEMINDEX_OPENAI_COMPAT_API_KEY?: string;
  MEMINDEX_OPENAI_COMPAT_API_KEYS?: string;
  MEMINDEX_OPENAI_COMPAT_BASE_URL?: string;
  MEMINDEX_OPENAI_COMPAT_MODEL?: string;
  MEMINDEX_QUOTA_FALLBACK_PROVIDER?: string;
  MEMINDEX_QUOTA_FALLBACK_MODEL?: string;

  MEMINDEX_CONTEXT_SHOW_READ_TOKENS?: string;
  MEMINDEX_CONTEXT_SHOW_WORK_TOKENS?: string;
  MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT?: string;
  MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT?: string;

  MEMINDEX_CONTEXT_FULL_COUNT?: string;
  MEMINDEX_CONTEXT_FULL_FIELD?: string;
  MEMINDEX_CONTEXT_SESSION_COUNT?: string;

  MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY?: string;
  MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE?: string;
  MEMINDEX_FILE_READ_GATE_ENABLED?: string;
  MEMINDEX_ENDLESS_MODE_ENABLED?: string;

  CLAUDE_CODE_PATH?: string;
}

export interface SavingsBucket {
  label: string;
  observations: number;
  readTokens: number;
  workTokens: number;
  tokensSaved: number;
  dollarsSaved: number;
}

export interface SavingsReport {
  days: number;
  total: SavingsBucket;
  perDay: SavingsBucket[];
  perProject: SavingsBucket[];
  unmeasuredObservations: number;
  isEstimate: boolean;
  explanation: string;
}
