import { executableFingerprint } from './executable-fingerprint.js';

export type DependencyStatusKind =
  | 'setup_required'
  | 'vector_search_unavailable';

export type DependencyName = 'claude_cli' | 'codex_cli' | 'observer_dir' | 'uvx' | 'chroma';

export interface DependencyStatus {
  dependency: DependencyName;
  kind: DependencyStatusKind;
  message: string;
  remediation?: string;
  recordedAtMs: number;
  executablePath?: string;
  executableFingerprint?: string;
}

export const CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS = 30_000;

export const CLAUDE_CLI_SETUP_REMEDIATION =
  'Install or update Claude Code CLI, then restart memindex. Try `claude update`, ' +
  '`npm install -g @anthropic-ai/claude-code@latest`, or set CLAUDE_CODE_PATH in ~/.memindex/settings.json.';

export const CLAUDE_CLI_IS_CODEX_REMEDIATION =
  'The Claude observer resolved the Codex CLI, which cannot run it. To run memory on your ChatGPT/Codex ' +
  'subscription, set MEMINDEX_PROVIDER to codex in ~/.memindex/settings.json; otherwise point ' +
  'CLAUDE_CODE_PATH at the Claude Code CLI.';

function isCodexExecutable(executablePath: string): boolean {
  const name = executablePath.split(/[\\/]/).pop() ?? '';
  return /^codex(\.(exe|cmd|bat|com|ps1))?$/i.test(name);
}

export const CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS = 5 * 60_000;

export const CODEX_CLI_SETUP_REMEDIATION =
  'Install the Codex CLI and run `codex login` with your ChatGPT account as the user running memindex, ' +
  'or set MEMINDEX_CODEX_PATH in ~/.memindex/settings.json. Codex starts check again every 5 minutes.';

export const OBSERVER_DIR_SETUP_REMEDIATION =
  'Make the memindex data directory (MEMINDEX_DATA_DIR, ~/.memindex by default) a writable directory: ' +
  'not a file, and not on a read-only volume. The next captured event checks it again.';

export const OBSERVER_DIR_UNUSABLE_CODE = 'observer_dir_unusable';

export const UVX_VECTOR_SEARCH_REMEDIATION =
  'Install uv/uvx and make uvx visible to the worker PATH, then restart memindex. ' +
  'Try `curl -LsSf https://astral.sh/uv/install.sh | sh` or `brew install uv`.';

export const CHROMA_VECTOR_SEARCH_REMEDIATION =
  'Stop the other memindex worker using the same Chroma data directory, or configure a distinct ' +
  'MEMINDEX_DATA_DIR / remote Chroma instance, then restart memindex.';

const statuses = new Map<DependencyName, DependencyStatus>();

export interface DependencyHealthSnapshot {
  degraded: boolean;
  statuses: DependencyStatus[];
}

export function recordDependencyStatus(
  dependency: DependencyName,
  kind: DependencyStatusKind,
  message: string,
  remediation?: string,
): DependencyStatus {
  const status: DependencyStatus = {
    dependency,
    kind,
    message,
    ...(remediation ? { remediation } : {}),
    recordedAtMs: Date.now(),
  };
  statuses.set(dependency, status);
  return status;
}

export function recordClaudeCliSetupRequired(message: string, executablePath?: string): DependencyStatus {
  const remediation = executablePath && isCodexExecutable(executablePath)
    ? CLAUDE_CLI_IS_CODEX_REMEDIATION
    : CLAUDE_CLI_SETUP_REMEDIATION;
  const status = recordDependencyStatus('claude_cli', 'setup_required', message, remediation);
  if (executablePath) {
    status.executablePath = executablePath;
    status.executableFingerprint = executableFingerprint(executablePath);
  }
  return status;
}

export function recordClaudeSetupRequired(error: { message: string; code?: string; executablePath?: string }): DependencyStatus {
  if (error.code === OBSERVER_DIR_UNUSABLE_CODE) {
    return recordDependencyStatus('observer_dir', 'setup_required', error.message, OBSERVER_DIR_SETUP_REMEDIATION);
  }
  return recordClaudeCliSetupRequired(error.message, error.executablePath);
}

export function recordCodexCliSetupRequired(message: string, remediation: string = CODEX_CLI_SETUP_REMEDIATION): DependencyStatus {
  return recordDependencyStatus('codex_cli', 'setup_required', message, remediation);
}

export function recordUvxVectorSearchUnavailable(message: string): DependencyStatus {
  return recordDependencyStatus('uvx', 'vector_search_unavailable', message, UVX_VECTOR_SEARCH_REMEDIATION);
}

export function recordChromaVectorSearchUnavailable(message: string): DependencyStatus {
  return recordDependencyStatus('chroma', 'vector_search_unavailable', message, CHROMA_VECTOR_SEARCH_REMEDIATION);
}

export function clearDependencyStatus(dependency: DependencyName): void {
  statuses.delete(dependency);
}

export function getDependencyStatus(dependency: DependencyName): DependencyStatus | null {
  return statuses.get(dependency) ?? null;
}

export function isDependencyStatusInCooldown(
  status: DependencyStatus,
  cooldownMs: number,
  nowMs: number = Date.now(),
): boolean {
  return nowMs - status.recordedAtMs < cooldownMs;
}

export function snapshotDependencyHealth(): DependencyHealthSnapshot {
  const currentStatuses = Array.from(statuses.values())
    .map(status => ({ ...status }))
    .sort((a, b) => a.dependency.localeCompare(b.dependency));
  return {
    degraded: currentStatuses.length > 0,
    statuses: currentStatuses,
  };
}

export function resetDependencyStatusesForTesting(): void {
  statuses.clear();
}
