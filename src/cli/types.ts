export interface NormalizedHookInput {
  sessionId: string;
  cwd: string;
  platform?: string;   
  prompt?: string;
  toolName?: string;
  nativeToolName?: string;
  toolInput?: unknown;
  toolResponse?: unknown;
  toolUseId?: string;
  transcriptPath?: string;
  lastAssistantMessage?: string;
  reason?: string;
  turnId?: string;
  stopHookActive?: boolean;
  permissionMode?: string;
  model?: string;
  sessionSource?: 'startup' | 'resume' | 'clear' | 'compact' | 'fork';
  hookEventName?: string;
  filePath?: string;
  edits?: unknown[];
  agentId?: string;
  submittedPrompt?: string | null;
  agentType?: string;    
  spoolAtEpochMs?: number;
  hookDeadlineEpochMs?: number;
}

export interface HookResult {
  continue?: boolean;
  suppressOutput?: boolean;
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext: string;
    permissionDecision?: 'allow' | 'deny';
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
  };
  systemMessage?: string;
  decision?: 'block' | 'approve';
  reason?: string;
  exitCode?: number;
}

export interface PlatformAdapter {
  normalizeInput(raw: unknown): NormalizedHookInput;
  normalizeInputs?(raw: unknown): NormalizedHookInput[];
  formatOutput(result: HookResult): unknown;
}

export interface EventHandler {
  execute(input: NormalizedHookInput): Promise<HookResult>;
}
