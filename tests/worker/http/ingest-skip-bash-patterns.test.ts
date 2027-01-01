
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { ingestObservation, isToolUseExcludedNow, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../../src/utils/logger.js';

describe('ingestObservation — MEMINDEX_SKIP_BASH_PATTERNS', () => {
  let prevPattern: string | undefined;

  beforeEach(() => {
    prevPattern = process.env.MEMINDEX_SKIP_BASH_PATTERNS;
    setIngestContext({
      sessionManager: {} as any,
      dbManager: {} as any,
      eventBroadcaster: {} as any,
    });
  });

  afterEach(() => {
    if (prevPattern === undefined) delete process.env.MEMINDEX_SKIP_BASH_PATTERNS;
    else process.env.MEMINDEX_SKIP_BASH_PATTERNS = prevPattern;
  });

  const bash = (command: string) =>
    ingestObservation({
      contentSessionId: 'test-session',
      toolName: 'Bash',
      toolInput: { command },
      toolResponse: {},
    });

  it('skips a Bash command that matches the pattern', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^(ls|cat|pwd)\\b';
    const result = await bash('ls -la');
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'bash_pattern_excluded' });
  });

  it('skips an Antigravity run_command using CommandLine before storing or queuing', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^private-command\\b';
    expect(await ingestObservation({
      contentSessionId: 'test-session', toolName: 'run_command',
      toolInput: { CommandLine: 'private-command --secret' }, toolResponse: {},
      platformSource: 'antigravity',
    })).toEqual({ ok: true, status: 'skipped', reason: 'bash_pattern_excluded' });
  });

  it('applies the same Antigravity exclusion when rechecking stored tool uses', () => {
    expect(isToolUseExcludedNow({
      tool_name: 'run_command', tool_input: JSON.stringify({ CommandLine: 'private-command --secret' }),
      cwd: null, agent_id: null, agent_type: null,
    }, { ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_SKIP_BASH_PATTERNS: '^private-command\\b' })).toBe(true);
  });

  it('does not skip a Bash command that fails to match', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^(ls|cat|pwd)\\b';
    await expect(bash('git commit -m "fix"')).rejects.toThrow();
  });

  it('skips a Codex exec_command whose cmd matches the pattern', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^(ls|cat|pwd)\\b';
    const result = await ingestObservation({
      contentSessionId: 'test-session',
      toolName: 'exec_command',
      toolInput: { cmd: 'pwd' },
      toolResponse: {},
    });
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'bash_pattern_excluded' });
  });

  it('skips a PowerShell command that matches the pattern', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^(ls|cat|pwd)\\b';
    const result = await ingestObservation({
      contentSessionId: 'test-session',
      toolName: 'PowerShell',
      toolInput: { command: 'pwd' },
      toolResponse: {},
    });
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'bash_pattern_excluded' });
  });

  it('does not skip a PowerShell command that fails to match', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^(ls|cat|pwd)\\b';
    await expect(ingestObservation({
      contentSessionId: 'test-session',
      toolName: 'PowerShell',
      toolInput: { command: 'Get-ChildItem -Force' },
      toolResponse: {},
    })).rejects.toThrow();
  });

  it('reads the PowerShell command from `command`, not other keys', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '.*';
    await expect(ingestObservation({
      contentSessionId: 'test-session',
      toolName: 'PowerShell',
      toolInput: { script: 'pwd' },
      toolResponse: {},
    })).rejects.toThrow();
  });

  // OpenClaw's shell tool is `exec`; Qwen Code sends the runtime tool id
  // `run_shell_command` through the Claude Code hook shape.
  it('skips OpenClaw exec and Qwen Code run_shell_command commands that match the pattern', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '^(ls|cat|pwd)\\b';
    const qwen = (command: string) => {
      const input = claudeCodeAdapter.normalizeInput({
        session_id: 'test-session', cwd: '/tmp', tool_name: 'run_shell_command', tool_input: { command }, tool_response: {},
      });
      return ingestObservation({
        contentSessionId: input.sessionId!, toolName: input.toolName!, toolInput: input.toolInput, toolResponse: input.toolResponse,
      });
    };
    const openclaw = (command: string) => ingestObservation({
      contentSessionId: 'test-session', platformSource: 'openclaw', toolName: 'exec', toolInput: { command }, toolResponse: '',
    });
    for (const run of [qwen, openclaw]) {
      expect(await run('ls -la')).toEqual({ ok: true, status: 'skipped', reason: 'bash_pattern_excluded' });
      await expect(run('git commit -m "fix"')).rejects.toThrow();
    }
  });

  it('never applies the pattern to non-shell tools', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '.*';
    await expect(ingestObservation({
      contentSessionId: 'test-session',
      toolName: 'Grep',
      toolInput: { command: 'ls', pattern: 'x' },
      toolResponse: {},
    })).rejects.toThrow();
  });

  it('ignores an invalid regex instead of dropping the observation', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '(unbalanced';
    await expect(bash('ls -la')).rejects.toThrow();
  });

  it('warns once for a persistent invalid regex, not on every observation', async () => {
    process.env.MEMINDEX_SKIP_BASH_PATTERNS = '(only-warn-once-' + process.pid;
    const warnings: string[] = [];
    const original = logger.warn;
    (logger as { warn: typeof logger.warn }).warn = ((_c: unknown, message: string) => {
      warnings.push(message);
    }) as typeof logger.warn;
    try {
      await expect(bash('ls -la')).rejects.toThrow();
      await expect(bash('ls -la')).rejects.toThrow();
    } finally {
      (logger as { warn: typeof logger.warn }).warn = original;
    }
    const invalidWarnings = warnings.filter(m => m.includes('MEMINDEX_SKIP_BASH_PATTERNS'));
    expect(invalidWarnings.length).toBe(1);
  });
});
