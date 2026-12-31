import { logger } from '../utils/logger.js';

const bashPatternCache = new Map<string, RegExp | null>();

function getBashSkipPattern(pattern: string): RegExp | null {
  const cached = bashPatternCache.get(pattern);
  if (cached !== undefined) return cached;

  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(pattern);
  } catch (error) {
    logger.warn('INGEST', 'Invalid MEMINDEX_SKIP_BASH_PATTERNS regex — ignoring', {
      pattern,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  bashPatternCache.set(pattern, compiled);
  return compiled;
}

export function shellCommandOf(toolName: string, toolInput: unknown): string {
  if (!toolInput || typeof toolInput !== 'object') return '';
  const input = toolInput as { command?: unknown; cmd?: unknown; CommandLine?: unknown };
  const command =
    toolName === 'exec_command' ? input.cmd
    : toolName === 'run_command' ? input.CommandLine
    : toolName === 'Bash' || toolName === 'bash' || toolName === 'Shell' || toolName === 'PowerShell' || toolName === 'execute_pwsh' ? input.command
    : undefined;
  return typeof command === 'string' ? command : '';
}

export function isShellCommandSkipped(toolName: string, toolInput: unknown, settings: { MEMINDEX_SKIP_BASH_PATTERNS?: string }): boolean {
  const configured = (settings.MEMINDEX_SKIP_BASH_PATTERNS ?? '').trim();
  const command = configured ? shellCommandOf(toolName, toolInput) : '';
  const pattern = command ? getBashSkipPattern(configured) : null;
  return pattern !== null && pattern.test(command);
}
