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

/** Some clients send the input as JSON text, which may be cut short. Text that is not JSON is the command itself. */
function serializedToolInput(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object') return value;
  } catch { /* cut short, or plain text */ }
  // A shell group also starts with `{`. Cut-off JSON goes on with a quoted name and a colon.
  if (!/^\s*\{\s*(?:$|"(?:\\.|[^"\\])*(?:$|"\s*(?::|$)))/.test(text)) return { command: text, cmd: text, CommandLine: text };
  const found: Record<string, string> = {};
  for (const [, key, raw] of text.matchAll(/"(command|cmd|CommandLine)"\s*:\s*"((?:\\.|[^"\\])*)/g)) {
    try { found[key] = JSON.parse(`"${raw}"`) as string; } catch { found[key] = raw; }
  }
  return found;
}

const COMMAND_FIELD_TOOLS = new Set(['Bash', 'bash', 'Shell', 'PowerShell', 'execute_pwsh', 'exec', 'run_shell_command']);

export function shellCommandOf(toolName: string, toolInput: unknown): string {
  const parsed = typeof toolInput === 'string' ? serializedToolInput(toolInput) : toolInput;
  if (!parsed || typeof parsed !== 'object') return '';
  const input = parsed as { command?: unknown; cmd?: unknown; CommandLine?: unknown };
  const command =
    toolName === 'exec_command' ? input.cmd
    : toolName === 'run_command' ? input.CommandLine
    : COMMAND_FIELD_TOOLS.has(toolName) ? input.command
    : undefined;
  return typeof command === 'string' ? command : '';
}

export function isShellCommandSkipped(toolName: string, toolInput: unknown, settings: { MEMINDEX_SKIP_BASH_PATTERNS?: string }): boolean {
  const configured = (settings.MEMINDEX_SKIP_BASH_PATTERNS ?? '').trim();
  const command = configured ? shellCommandOf(toolName, toolInput) : '';
  const pattern = command ? getBashSkipPattern(configured) : null;
  return pattern !== null && pattern.test(command);
}
