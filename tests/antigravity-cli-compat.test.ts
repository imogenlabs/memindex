import { removeTree } from '../src/shared/safe-remove.js';
import { describe, it, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { readFileSync } from 'fs';
import { antigravityCliAdapter, resolveAntigravityPreInvocation } from '../src/cli/adapters/antigravity-cli.js';
import { extractLastAssistantModel, extractLastAssistantTurn, extractLastMessage } from '../src/shared/transcript-parser.js';
import {
  buildAntigravityHooksConfig,
  describeAntigravityHooks,
  mergeHooksIntoConfig,
  removeMemIndexHooks,
  toSpaceFreePath,
} from '../src/services/integrations/AntigravityCliHooksInstaller.js';

const INSTALLER_PATH = 'src/services/integrations/AntigravityCliHooksInstaller.ts';

describe('AntigravityCliHooksInstaller - agy 1.2.1 event map', () => {
  const src = readFileSync(INSTALLER_PATH, 'utf-8');

  it('maps PreInvocation to session-init-context (the per-turn prompt record, plus context on old agy)', () => {
    expect(src).toContain("'PreInvocation': 'session-init-context'");
  });

  it('maps PostToolUse to observation and never registers PreToolUse', () => {
    expect(src).toContain("'PostToolUse': 'observation'");
    expect(src).not.toContain("'PreToolUse': ");
  });

  it('maps PostInvocation to observation', () => {
    expect(src).toContain("'PostInvocation': 'observation'");
  });

  it('maps Stop to summarize', () => {
    expect(src).toContain("'Stop': 'summarize'");
  });

  it('does NOT register the legacy Gemini-CLI event names (0 occurrences in agy)', () => {
    expect(src).not.toContain("'BeforeTool'");
    expect(src).not.toContain("'AfterTool'");
    expect(src).not.toContain("'BeforeAgent'");
    expect(src).not.toContain("'AfterAgent'");
    expect(src).not.toContain("'PreCompress'");
    expect(src).not.toContain("'Notification':");
  });

  it('uses the antigravity-cli hook command string, not gemini-cli', () => {
    expect(src).toContain('hook antigravity-cli');
    expect(src).not.toContain('hook gemini-cli');
  });
});

describe('AntigravityCliHooksInstaller - version-gated context injection', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/plugin/worker-service.cjs';

  for (const version of ['1.2.7', '1.2.10', '1.3.0', '2.0.0']) {
    it(`injects context only at SessionStart and records prompts on PreInvocation on agy ${version}`, () => {
      const hooks = buildAntigravityHooksConfig(BUN, WORKER, version).memindex;
      expect(hooks.SessionStart).toEqual([
        { type: 'command', command: `${BUN} ${WORKER} hook antigravity-cli context`, timeout: 30 },
      ]);
      expect(hooks.PreInvocation).toEqual([
        { type: 'command', command: `${BUN} ${WORKER} hook antigravity-cli session-init`, timeout: 30 },
      ]);
      const fallback = buildAntigravityHooksConfig(BUN, WORKER, '1.2.1').memindex;
      for (const event of ['PostToolUse', 'PostInvocation', 'Stop'] as const) {
        expect(hooks[event]).toEqual(fallback[event]);
      }
    });
  }

  for (const version of ['1.2.1', '1.2.6', '1.2.7-beta.1', 'unknown', undefined]) {
    it(`keeps the PreInvocation fallback for unconfirmed support (${version})`, () => {
      const hooks = buildAntigravityHooksConfig(BUN, WORKER, version).memindex;
      expect(hooks.SessionStart).toBeUndefined();
      expect(hooks.PreInvocation).toEqual([
        { type: 'command', command: `${BUN} ${WORKER} hook antigravity-cli session-init-context`, timeout: 30 },
      ]);
    });
  }

  for (const version of ['1.2.7', '1.2.1']) {
    it(`migrates only our stale context hook on agy ${version}`, () => {
      const existing = {
        memindex: { enabled: false, PreInvocation: [{ command: 'stale-context' }], customEvent: ['keep'] },
        other: { PreInvocation: [{ command: 'other-context' }] },
        PreInvocation: [{ hooks: [{ name: 'memindex', command: 'legacy' }, { name: 'other', command: 'keep' }] }],
      } as unknown as Parameters<typeof mergeHooksIntoConfig>[0];
      const incoming = buildAntigravityHooksConfig(BUN, WORKER, version);
      const merged = mergeHooksIntoConfig(existing, incoming) as Record<string, any>;
      expect(merged.memindex.PreInvocation).toEqual(incoming.memindex.PreInvocation);
      expect(merged.memindex.SessionStart).toEqual(incoming.memindex.SessionStart);
      expect(merged.memindex.enabled).toBe(false);
      expect(merged.memindex.customEvent).toEqual(['keep']);
      expect(merged.other).toEqual(existing.other);
      expect(merged.PreInvocation).toEqual([{ hooks: [{ name: 'other', command: 'keep' }] }]);
      expect(mergeHooksIntoConfig(merged, incoming)).toEqual(merged);
      expect((existing.memindex as any).PreInvocation).toEqual([{ command: 'stale-context' }]);
    });
  }

  it('normalizes the SessionStart payload and returns context as injectSteps', () => {
    const input = antigravityCliAdapter.normalizeInput({
      conversationId: 'new-session', workspacePaths: ['/workspace'],
      transcriptPath: '/nonexistent/transcript.jsonl', modelName: 'gemini',
      artifactDirectoryPath: '/artifacts',
    });
    expect(input.sessionId).toBe('new-session');
    expect(input.cwd).toBe('/workspace');
    expect(input.toolName).toBeUndefined();
    expect(antigravityCliAdapter.formatOutput({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'past context' },
    })).toEqual({ injectSteps: [{ ephemeralMessage: 'past context' }] });
  });
});

describe('AntigravityCliHooksInstaller - installed agy detection', () => {
  for (const version of ['1.2.7', '1.2.1', 'unknown', 'unavailable']) {
    it.skipIf(process.platform === 'win32')(`installs the correct context hook for ${version} using a disposable probe HOME`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'agy-install-'));
      const home = join(dir, 'home');
      const hooksDir = join(home, '.gemini', 'config');
      mkdirSync(hooksDir, { recursive: true });
      const hooksPath = join(hooksDir, 'hooks.json');
      const other = { PreInvocation: [{ command: 'other-context' }] };
      writeFileSync(hooksPath, JSON.stringify({
        memindex: { PreInvocation: [{ command: 'stale-context' }] }, other,
      }));
      const report = join(dir, 'probe-home.txt');
      writeFileSync(join(dir, 'agy'), `#!/bin/sh
[ "$1" = '--version' ] || exit 2
printf '%s' "$HOME" > "$AGY_PROBE_REPORT"
[ "$AGY_FIXTURE_VERSION" != 'unavailable' ] || exit 1
printf '%s\\n' "$AGY_FIXTURE_VERSION"
`, { mode: 0o755 });
      const result = spawnSync(process.execPath, ['--eval', `
        const { installAntigravityCliHooks } = await import(${JSON.stringify(join(process.cwd(), INSTALLER_PATH))});
        process.exit(await installAntigravityCliHooks());
      `], {
        encoding: 'utf8', timeout: 15000,
        env: {
          ...process.env, HOME: home, PATH: dir,
          CLAUDE_PLUGIN_ROOT: join(process.cwd(), 'plugin'),
          AGY_FIXTURE_VERSION: version, AGY_PROBE_REPORT: report,
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const installed = JSON.parse(readFileSync(hooksPath, 'utf8'));
      const contextEvent = version === '1.2.7' ? 'SessionStart' : 'PreInvocation';
      expect(installed.memindex[contextEvent]).toHaveLength(1);
      expect(installed.memindex[contextEvent][0].command).toEndWith(
        version === '1.2.7' ? 'hook antigravity-cli context' : 'hook antigravity-cli session-init-context',
      );
      expect(installed.memindex.PreInvocation[0].command).toEndWith(
        version === '1.2.7' ? 'hook antigravity-cli session-init' : 'hook antigravity-cli session-init-context',
      );
      expect(installed.memindex.PreToolUse).toBeUndefined();
      if (version !== '1.2.7') expect(installed.memindex.SessionStart).toBeUndefined();
      expect(installed.other).toEqual(other);
      expect(readFileSync(report, 'utf8')).not.toBe(home);
      expect(readFileSync(report, 'utf8')).toStartWith(tmpdir());
    });
  }
});

describe('AntigravityCliHooksInstaller - hooks.json target (not settings.json)', () => {
  const src = readFileSync(INSTALLER_PATH, 'utf-8');

  it('writes hooks to ~/.gemini/config/hooks.json (the file agy loads)', () => {
    expect(src).toContain("path.join(GEMINI_CONFIG_DIR, 'config', 'hooks.json')");
    expect(src).toContain('writeAntigravityHooksConfig');
  });

  it('does not write hooks into settings.json on install', () => {
    expect(src).toContain('writeAntigravityHooksAndSetupContext(mergedHooks)');
    expect(src).toContain('writeAntigravityHooksConfig(mergedHooks)');
  });

  it('emits bare (unquoted) forward-slashed hook command paths (agy splits on spaces, keeps quotes)', () => {
    expect(src).toContain('hook antigravity-cli ${internalEvent}');
    expect(src).not.toContain('"${escapedBunPath}" "${escapedWorkerPath}"');
  });

  it('still targets the shared ~/.gemini GEMINI.md context file', () => {
    expect(src).toContain("path.join(GEMINI_CONFIG_DIR, 'GEMINI.md')");
  });

  it('dual-writes MCP config to both B0-confirmed candidate paths', () => {
    expect(src).toContain("path.join(GEMINI_CONFIG_DIR, 'antigravity', 'mcp_config.json')");
    expect(src).toContain("path.join(GEMINI_CONFIG_DIR, 'config', 'mcp_config.json')");
  });

  it('writes the rules/context placeholder to the plural, home-relative .agents/rules path', () => {
    expect(src).toContain("path.join(homedir(), '.agents', 'rules', 'memindex-context.md')");
  });
});

describe('AntigravityCliHooksInstaller - agy hooks.json schema (issue #4196)', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/home/u/.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs';
  const config = buildAntigravityHooksConfig(BUN, WORKER) as Record<string, any>;
  const memIndex = config['memindex'];

  it('nests every event under the "memindex" hook name (not event names)', () => {
    expect(Object.keys(config)).toEqual(['memindex']);
    for (const event of ['PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop']) {
      expect(Array.isArray(memIndex[event])).toBe(true);
    }
  });

  it('never registers PreToolUse, which agy reads as auto-approval', () => {
    expect(memIndex.PreToolUse).toBeUndefined();
  });

  it('uses the grouped (matcher + hooks) shape only for PostToolUse', () => {
    for (const event of ['PostToolUse']) {
      const groups = memIndex[event];
      expect(groups).toHaveLength(1);
      expect(groups[0].matcher).toBe('*');
      expect(Array.isArray(groups[0].hooks)).toBe(true);
      expect(groups[0].hooks[0].command).toContain('hook antigravity-cli');
    }
  });

  it('uses flat handler arrays for PreInvocation/PostInvocation/Stop', () => {
    for (const event of ['PreInvocation', 'PostInvocation', 'Stop']) {
      const handlers = memIndex[event];
      expect(handlers).toHaveLength(1);
      expect(handlers[0].command).toContain('hook antigravity-cli');
      expect(handlers[0].matcher).toBeUndefined();
      expect(handlers[0].hooks).toBeUndefined();
    }
  });

  it('writes timeout in seconds (agy default 30), never the old 10000', () => {
    const handlers = [
      memIndex.PreInvocation[0],
      memIndex.PostToolUse[0].hooks[0],
      memIndex.PostInvocation[0],
      memIndex.Stop[0],
    ];
    for (const handler of handlers) {
      expect(handler.timeout).toBe(30);
      expect(handler.timeout).not.toBe(10000);
      expect(handler.type).toBe('command');
    }
  });

  it('keeps the hook name on the top-level key, not on individual handlers', () => {
    expect(memIndex.PreInvocation[0].name).toBeUndefined();
    expect(memIndex.PostToolUse[0].hooks[0].name).toBeUndefined();
  });
});

describe('AntigravityCliHooksInstaller - merge/uninstall migrate and preserve', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/home/u/.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs';

  it('preserves other named hooks and replaces memindex idempotently', () => {
    const existing = {
      'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: './lint.sh' }] }] },
      'memindex': { PreInvocation: [{ command: 'stale-command' }] },
    } as unknown as Parameters<typeof mergeHooksIntoConfig>[0];

    const merged = mergeHooksIntoConfig(existing, buildAntigravityHooksConfig(BUN, WORKER)) as Record<string, any>;

    expect(merged['lint-checker']).toEqual(existing['lint-checker']);
    expect(merged['memindex'].PreInvocation).toHaveLength(1);
    expect(merged['memindex'].PreInvocation[0].command).not.toBe('stale-command');

    const twice = mergeHooksIntoConfig(
      merged as unknown as Parameters<typeof mergeHooksIntoConfig>[0],
      buildAntigravityHooksConfig(BUN, WORKER),
    ) as Record<string, any>;
    expect(twice['memindex'].PreInvocation).toHaveLength(1);
    expect(twice['memindex'].PostToolUse).toHaveLength(1);
  });

  it('migrates legacy event-keyed memindex entries and keeps others', () => {
    const existing = {
      PreInvocation: [{ matcher: '*', hooks: [{ name: 'memindex', type: 'command', command: 'old', timeout: 10000 }] }],
      PreToolUse: [{ matcher: '*', hooks: [{ name: 'memindex', type: 'command', command: 'old' }] }],
      'other-tool': { Stop: [{ command: './other.sh' }] },
    } as unknown as Parameters<typeof mergeHooksIntoConfig>[0];

    const merged = mergeHooksIntoConfig(existing, buildAntigravityHooksConfig(BUN, WORKER)) as Record<string, any>;

    expect(merged.PreInvocation).toBeUndefined();
    expect(merged.PreToolUse).toBeUndefined();
    expect(merged['other-tool']).toEqual(existing['other-tool']);
    expect(merged['memindex'].PreInvocation).toHaveLength(1);
  });

  it('uninstall removes only memindex (named + legacy) and keeps other hooks', () => {
    const config = {
      'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: './lint.sh' }] }] },
      'memindex': {
        PreInvocation: [{ command: 'a' }],
        PreToolUse: [{ matcher: '*', hooks: [{ command: 'b' }] }],
      },
      PreToolUse: [{ matcher: '*', hooks: [{ name: 'memindex', command: 'c' }, { name: 'other', command: 'd' }] }],
    } as unknown as Parameters<typeof removeMemIndexHooks>[0];

    const { config: cleaned, removed } = removeMemIndexHooks(config) as { config: Record<string, any>; removed: number };

    expect(cleaned['memindex']).toBeUndefined();
    expect(cleaned['lint-checker']).toEqual((config as Record<string, any>)['lint-checker']);
    expect(cleaned.PreToolUse).toHaveLength(1);
    expect(cleaned.PreToolUse[0].hooks).toHaveLength(1);
    expect(cleaned.PreToolUse[0].hooks[0].name).toBe('other');
    expect(removed).toBe(3);
  });
});

describe('AntigravityCliHooksInstaller - status sees leftover legacy hooks (issue #4196)', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/home/u/.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs';

  it('counts legacy memindex handlers next to a current install, without touching the config', () => {
    const config = {
      ...buildAntigravityHooksConfig(BUN, WORKER),
      PreToolUse: [{ matcher: '*', hooks: [{ name: 'memindex', command: 'old' }, { name: 'other', command: 'keep' }] }],
      Stop: [{ matcher: '*', hooks: [{ name: 'memindex', command: 'old', timeout: 10000 }] }],
    } as unknown as Parameters<typeof describeAntigravityHooks>[0];

    const { installedEvents, legacyHandlerCount } = describeAntigravityHooks(config);

    expect(installedEvents).toEqual(['PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop']);
    expect(legacyHandlerCount).toBe(2);
    expect((config as Record<string, any>).PreToolUse[0].hooks).toHaveLength(2);
    expect((config as Record<string, any>).Stop).toHaveLength(1);
  });

  it("does not count another tool's top-level event arrays as memindex leftovers", () => {
    const config = {
      Stop: [{ matcher: '*', hooks: [{ name: 'other', command: './other.sh' }] }],
    } as unknown as Parameters<typeof describeAntigravityHooks>[0];

    expect(describeAntigravityHooks(config)).toEqual({ installedEvents: [], legacyHandlerCount: 0 });
  });
});

describe('antigravityCliAdapter - normalizeInput (camelCase protojson stdin)', () => {
  it('reads cwd from workspacePaths[0]', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp/agy-workspace'],
      conversationId: 'conv-1',
    });
    expect(result.cwd).toBe('/tmp/agy-workspace');
  });

  it('reads sessionId from conversationId', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'conv-abc',
    });
    expect(result.sessionId).toBe('conv-abc');
  });

  it('reads transcriptPath from the camelCase transcriptPath field', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      transcriptPath: '/tmp/does-not-exist.jsonl',
    });
    expect(result.transcriptPath).toBe('/tmp/does-not-exist.jsonl');
  });

  it('falls back to process.cwd() when nothing provides a cwd', () => {
    const savedCwd = process.env.GEMINI_CWD;
    const savedProjectDir = process.env.GEMINI_PROJECT_DIR;
    const savedClaudeDir = process.env.CLAUDE_PROJECT_DIR;
    delete process.env.GEMINI_CWD;
    delete process.env.GEMINI_PROJECT_DIR;
    delete process.env.CLAUDE_PROJECT_DIR;
    try {
      const result = antigravityCliAdapter.normalizeInput({ conversationId: 'c' });
      expect(result.cwd).toBe(process.cwd());
    } finally {
      if (savedCwd !== undefined) process.env.GEMINI_CWD = savedCwd;
      if (savedProjectDir !== undefined) process.env.GEMINI_PROJECT_DIR = savedProjectDir;
      if (savedClaudeDir !== undefined) process.env.CLAUDE_PROJECT_DIR = savedClaudeDir;
    }
  });

  it('extracts toolName/toolInput from a PostToolUse toolCall and records it as completed', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Read', args: { path: '/tmp/x' } },
      stepIdx: 3,
    });
    expect(result.toolName).toBe('Read');
    expect(result.toolInput).toEqual({ path: '/tmp/x' });
    expect(result.toolResponse).toEqual({ status: 'completed' });
  });

  it('records a PostToolUse error from the error key', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Bash', args: { command: 'boom' } },
      error: 'command failed',
    });
    expect(result.toolName).toBe('Bash');
    expect(result.toolResponse).toEqual({ is_error: true, error: 'command failed' });
  });

  it('preserves PostToolUse result output from agy 1.5+, including non-zero shell exits and error+result combinations', () => {
    const ok = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: 'echo hi' } },
      stepIdx: 2,
      error: '',
      result: 'Command exited with code 0.\n\nCommand output:\nhi\r\n',
    });
    expect(ok.toolResponse).toBe('Command exited with code 0.\n\nCommand output:\nhi\r\n');
    expect(ok.toolUseId).toBe('c-step-2');

    const nonZero = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_2', name: 'run_command', args: { CommandLine: 'exit 7' } },
      stepIdx: 4,
      error: '',
      result: 'Command exited with code 7.\n\nCommand output:\nstderr detail\r\n',
    });
    expect(nonZero.toolResponse).toBe('Command exited with code 7.\n\nCommand output:\nstderr detail\r\n');

    const errWithResult = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_3', name: 'run_command', args: { CommandLine: 'fail' } },
      error: 'exit status 1',
      result: 'partial output',
    });
    expect(errWithResult.toolResponse).toEqual({
      is_error: true,
      error: 'exit status 1',
      result: 'partial output',
    });
    expect(errWithResult.toolUseId).toBe('c-call_3');

    const emptyResult = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_4', name: 'run_command', args: { CommandLine: 'true' } },
      error: '',
      result: '   ',
    });
    expect(emptyResult.toolResponse).toEqual({ status: 'completed' });
  });

  it('makes no observation for an invocation payload without a transcript', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      invocationNum: 1,
      initialNumSteps: 0,
    });
    expect(result.toolName).toBeUndefined();
    expect(result.toolInput).toEqual({ prompt: 'User Query' });
    expect(result.toolResponse).toBeUndefined();
  });

  it('pulls prompt (USER_INPUT) and response (PLANNER_RESPONSE) from the transcript on an invocation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-transcript-'));
    const transcriptPath = join(dir, 'transcript.jsonl');
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>fix the bug</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, source: 'MODEL', type: 'RUN_COMMAND', content: 'ls' }),
        JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'I fixed it.' }),
      ].join('\n') + '\n',
    );

    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: [dir],
      conversationId: 'c',
      transcriptPath,
      invocationNum: 1,
      initialNumSteps: 0,
    });

    expect(result.prompt).toBe('fix the bug');
    expect(result.toolInput).toEqual({ prompt: 'fix the bug' });
    expect(result.toolResponse).toEqual({ response: 'I fixed it.' });
  });
});

describe('antigravityCliAdapter - native camelCase and toolCall support', () => {
  it('normalizes Antigravity CLI camelCase conversationId, workspacePaths, and toolCall', () => {
    const result = antigravityCliAdapter.normalizeInput({
      conversationId: 'conv-12345',
      workspacePaths: ['/path/to/project'],
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'npm test' },
      },
    });

    expect(result.sessionId).toBe('conv-12345');
    expect(result.cwd).toBe('/path/to/project');
    expect(result.toolName).toBe('run_command');
    expect(result.toolInput).toEqual({ CommandLine: 'npm test' });
  });

  it('normalizes Antigravity CLI Stop event termination payload', () => {
    const result = antigravityCliAdapter.normalizeInput({
      conversationId: 'conv-999',
      workspacePaths: ['/path/to/project'],
      transcriptPath: '/path/to/transcript.jsonl',
      terminationReason: 'model_stop',
    });

    expect(result.sessionId).toBe('conv-999');
    expect(result.cwd).toBe('/path/to/project');
    expect(result.transcriptPath).toBe('/path/to/transcript.jsonl');
  });
});

describe('platform-source - antigravity-cli support', () => {
  it('normalizes antigravity, agy, and antigravity-cli to antigravity-cli', async () => {
    const { normalizePlatformSource, sortPlatformSources } = await import('../src/shared/platform-source.js');
    expect(normalizePlatformSource('antigravity')).toBe('antigravity-cli');
    expect(normalizePlatformSource('agy')).toBe('antigravity-cli');
    expect(normalizePlatformSource('antigravity-cli')).toBe('antigravity-cli');
    expect(normalizePlatformSource('ANTIGRAVITY')).toBe('antigravity-cli');

    expect(normalizePlatformSource('Antigravity CLI')).toBe('antigravity-cli');

    const sorted = sortPlatformSources(['cursor', 'antigravity-cli', 'codex', 'claude']);
    expect(sorted).toEqual(['claude', 'codex', 'antigravity-cli', 'cursor']);
  });

  it('matches whole tokens only, so unrelated names are left alone', async () => {
    const { normalizePlatformSource } = await import('../src/shared/platform-source.js');
    expect(normalizePlatformSource('legacy-agy-tool')).toBe('legacy-agy-tool');
    expect(normalizePlatformSource('agyle')).toBe('agyle');
  });

  it('gives the source a badge colour in the viewer and on Observation TV', () => {
    const viewer = readFileSync(join(import.meta.dir, '../src/ui/viewer-template.html'), 'utf-8');
    const tv = readFileSync(join(import.meta.dir, '../src/ui/tv.html'), 'utf-8');
    expect(viewer).toContain('.source-antigravity-cli {');
    expect(viewer).toContain('color: var(--color-source-antigravity-cli-text);');
    expect(viewer).toContain('--color-source-antigravity-cli-text: #21647c;');
    expect(viewer).toContain('--color-source-antigravity-cli-text: #8dd2e9;');
    expect(tv).toContain("'antigravity-cli': '#0284c7'");
  });
});

describe('antigravityCliAdapter - formatOutput (strict protojson stdout)', () => {
  it('never answers {"decision":"allow"}, whatever the payload looks like', () => {
    antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Read', args: {} },
    });
    const out = antigravityCliAdapter.formatOutput({ continue: true, suppressOutput: true }) as Record<string, unknown>;
    expect(out).toEqual({});
  });

  it('emits {} for a PostToolUse (toolCall + error key)', () => {
    antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Read', args: {} },
      error: '',
    });
    const out = antigravityCliAdapter.formatOutput({ continue: true, suppressOutput: true }) as Record<string, unknown>;
    expect(out).toEqual({});
  });

  it('emits injectSteps for a context-injection result and strips ANSI', () => {
    antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      invocationNum: 1,
    });
    const out = antigravityCliAdapter.formatOutput({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '\u001b[31mpast context\u001b[0m' },
    }) as Record<string, unknown>;
    expect(out).toEqual({ injectSteps: [{ ephemeralMessage: 'past context' }] });
  });

  it('emits {} for an invocation/Stop result with no context', () => {
    antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      terminationReason: 'done',
    });
    const out = antigravityCliAdapter.formatOutput({ continue: true, suppressOutput: true }) as Record<string, unknown>;
    expect(out).toEqual({});
  });

  it('emits a deny decision when the result blocks', () => {
    antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Read', args: {} },
    });
    const out = antigravityCliAdapter.formatOutput({ continue: false, reason: 'nope' }) as Record<string, unknown>;
    expect(out).toEqual({ decision: 'deny', reason: 'nope' });
  });

  it('never emits Claude-style continue/systemMessage/hookSpecificOutput fields', () => {
    antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Read', args: {} },
    });
    const out = antigravityCliAdapter.formatOutput({
      continue: true,
      systemMessage: 'hi',
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: '' },
    }) as Record<string, unknown>;
    expect('continue' in out).toBe(false);
    expect('systemMessage' in out).toBe(false);
    expect('hookSpecificOutput' in out).toBe(false);
  });
});

describe('transcript-parser - Antigravity PLANNER_RESPONSE / USER_INPUT nodes', () => {
  function writeTranscript(lines: object[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'agy-parser-'));
    const p = join(dir, 'transcript.jsonl');
    writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return p;
  }

  it('extracts the last PLANNER_RESPONSE as the assistant message', () => {
    const p = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hello' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'first answer' },
      { type: 'RUN_COMMAND', source: 'MODEL', content: 'ls -la' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'final answer' },
    ]);
    expect(extractLastMessage(p, 'assistant')).toBe('final answer');
  });

  it('extracts the last USER_INPUT as the user message', () => {
    const p = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'first request' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'ok' },
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'second request' },
    ]);
    expect(extractLastMessage(p, 'user')).toBe('second request');
  });

  it('does not treat MODEL-sourced tool nodes as assistant text', () => {
    const p = writeTranscript([
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'the real answer' },
      { type: 'VIEW_FILE', source: 'MODEL', content: 'file contents that must be ignored' },
    ]);
    expect(extractLastMessage(p, 'assistant')).toBe('the real answer');
  });

  it('extracts the newest top-level model from Antigravity PLANNER_RESPONSE entries', () => {
    const p = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hello' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-3.8-flash', content: 'first' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-high', content: 'second' },
    ]);
    expect(extractLastAssistantModel(p)).toBe('gemini-4-neon-high');
    expect(extractLastAssistantTurn(p, true)).toEqual({ text: 'second', model: 'gemini-4-neon-high' });
  });

  it('synthesizes a fallback description when Antigravity ends on tool-only PLANNER_RESPONSE entries, and prefers real text when present', () => {
    const toolOnly = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'check files' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/home/user/project/app.ts"' } },
          { name: 'run_command', args: { CommandLine: '"bun test"' } },
        ],
      },
    ]);
    expect(extractLastAssistantTurn(toolOnly, true)).toEqual({
      text: '[Session ended mid-task. Last tools used: read_file(/home/user/project/app.ts), run_command(bun test)]',
      model: 'gemini-4-neon-high',
    });

    const withEarlierText = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'check files' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-high', content: 'Summary before final tool.' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"bun test"' } }],
      },
    ]);
    expect(extractLastMessage(withEarlierText, 'assistant')).toBe('Summary before final tool.');
  });

  it('strips <private> blocks from Antigravity tool-only commands and paths before 60-char truncation', () => {
    const privatePastCutoff = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'run secret command' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        tool_calls: [
          {
            name: 'run_command',
            args: {
              CommandLine: JSON.stringify(
                'echo prefix <private>SENSITIVE_TOKEN_EXTENDING_PAST_SIXTY_CHARACTER_BOUNDARY_1234567890</private> suffix',
              ),
            },
          },
          {
            name: 'run_command',
            args: { CommandLine: JSON.stringify('<private>ONLY_PRIVATE_SECRET_COMMAND</private>') },
          },
          {
            name: 'read_file',
            args: { Path: JSON.stringify('/tmp/<private>secret-dir</private>/notes.md') },
          },
        ],
      },
    ]);
    const extracted = extractLastAssistantTurn(privatePastCutoff, true);
    expect(extracted.model).toBe('gemini-4-neon-high');
    expect(extracted.text).not.toContain('<private>');
    expect(extracted.text).not.toContain('SENSITIVE_TOKEN');
    expect(extracted.text).not.toContain('ONLY_PRIVATE_SECRET');
    expect(extracted.text).not.toContain('secret-dir');
    expect(extracted.text).toBe(
      '[Session ended mid-task. Last tools used: run_command(echo prefix  suffix), run_command, read_file(/tmp//notes.md)]',
    );
  });
});

describe('AntigravityCliHooksInstaller - PreToolUse is removed from existing installs', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/plugin/worker-service.cjs';
  const stalePreToolUse = [{ matcher: '*', hooks: [{ type: 'command', command: 'bun worker hook antigravity-cli observation', timeout: 30 }] }];

  for (const version of ['1.2.7', '1.2.1']) {
    it(`drops our PreToolUse on reinstall (agy ${version}) and keeps every hook that is not ours`, () => {
      const lint = { PreToolUse: [{ matcher: 'run_command', hooks: [{ command: './lint.sh' }] }] };
      const existing = {
        memindex: { PreToolUse: stalePreToolUse, PostToolUse: stalePreToolUse, customEvent: ['keep'] },
        'lint-checker': lint,
        PreToolUse: [{ matcher: '*', hooks: [{ name: 'memindex', command: 'legacy' }, { name: 'other', command: 'keep' }] }],
      } as unknown as Parameters<typeof mergeHooksIntoConfig>[0];

      const merged = mergeHooksIntoConfig(existing, buildAntigravityHooksConfig(BUN, WORKER, version)) as Record<string, any>;

      expect(merged.memindex.PreToolUse).toBeUndefined();
      expect(merged.memindex.customEvent).toEqual(['keep']);
      expect(merged.memindex.PostToolUse).toHaveLength(1);
      expect(merged['lint-checker']).toEqual(lint);
      expect(merged.PreToolUse).toEqual([{ matcher: '*', hooks: [{ name: 'other', command: 'keep' }] }]);
    });
  }

  it('counts and removes a leftover PreToolUse when uninstalling', () => {
    const config = { memindex: { PreToolUse: stalePreToolUse, Stop: [{ command: 'x' }] } } as unknown as Parameters<typeof removeMemIndexHooks>[0];
    const { config: cleaned, removed } = removeMemIndexHooks(config);
    expect(cleaned).toEqual({});
    expect(removed).toBe(2);
  });

  it('reinstalling through the real installer rewrites an old hooks.json without PreToolUse', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-pretool-'));
    const home = join(dir, 'home');
    const hooksDir = join(home, '.gemini', 'config');
    mkdirSync(hooksDir, { recursive: true });
    const hooksPath = join(hooksDir, 'hooks.json');
    const other = { PreToolUse: [{ matcher: '*', hooks: [{ command: './other.sh' }] }] };
    writeFileSync(hooksPath, JSON.stringify({ memindex: { PreToolUse: stalePreToolUse }, other }));
    const result = spawnSync(process.execPath, ['--eval', `
      const { installAntigravityCliHooks } = await import(${JSON.stringify(join(process.cwd(), INSTALLER_PATH))});
      process.exit(await installAntigravityCliHooks());
    `], {
      encoding: 'utf8', timeout: 15000,
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', CLAUDE_PLUGIN_ROOT: join(process.cwd(), 'plugin') },
    });
    expect(result.status).toBe(0);
    const installed = JSON.parse(readFileSync(hooksPath, 'utf8'));
    expect(installed.memindex.PreToolUse).toBeUndefined();
    expect(Object.keys(installed.memindex).sort()).toEqual(['PostInvocation', 'PostToolUse', 'PreInvocation', 'Stop']);
    expect(installed.other).toEqual(other);
    // This test starts a real child process, which spawnSync above already bounds at 15 s.
    // The 5 s default would cut the child off first on a stalled Windows runner.
  }, 20000);
});

describe('antigravityCliAdapter - MCP tool names and one record per tool call', () => {
  const callMcpTool = {
    conversationId: 'conv-1',
    workspacePaths: ['/home/user/project'],
    stepIdx: 4,
    error: '',
    toolCall: {
      name: 'call_mcp_tool',
      args: { ServerName: 'memindex', ToolName: 'smart_outline', Arguments: { file_path: '/home/user/project/dump.sh' } },
    },
  };

  it('names a call_mcp_tool step after the MCP tool it called, with that tool\'s own arguments', () => {
    const result = antigravityCliAdapter.normalizeInput(callMcpTool);
    expect(result.toolName).toBe('mcp__memindex__smart_outline');
    expect(result.toolInput).toEqual({ file_path: '/home/user/project/dump.sh' });
    expect(result.toolResponse).toEqual({ status: 'completed' });
    expect(result.cwd).toBe('/home/user/project');
  });

  it('keeps a call_mcp_tool in an unrecognised shape as agy sent it', () => {
    const odd = { ...callMcpTool, toolCall: { name: 'call_mcp_tool', args: { Something: 'else' } } };
    const result = antigravityCliAdapter.normalizeInput(odd);
    expect(result.toolName).toBe('call_mcp_tool');
    expect(result.toolInput).toEqual({ Something: 'else' });
  });

  it('gives each tool call a stable id from the conversation and step, so a replayed hook is one record', () => {
    expect(antigravityCliAdapter.normalizeInput(callMcpTool).toolUseId).toBe('conv-1-step-4');
    expect(antigravityCliAdapter.normalizeInput(callMcpTool).toolUseId).toBe('conv-1-step-4');
    const { stepIdx: _drop, ...noStep } = callMcpTool;
    expect(antigravityCliAdapter.normalizeInput(noStep).toolUseId).toBeUndefined();
    expect(antigravityCliAdapter.normalizeInput({
      conversationId: 'conv-1', workspacePaths: ['/p'], invocationNum: 1, initialNumSteps: 0,
    }).toolUseId).toBeUndefined();
  });
});

describe('Antigravity prompts are recorded once per turn', () => {
  const transcript = (...nodes: Array<Record<string, unknown>>) => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-turn-'));
    const transcriptPath = join(dir, 'transcript.jsonl');
    writeFileSync(transcriptPath, nodes.map(node => JSON.stringify(node)).join('\n') + '\n');
    return transcriptPath;
  };
  const user = { type: 'USER_INPUT', content: '<USER_REQUEST>fix the bug</USER_REQUEST>' };
  const planner = { type: 'PLANNER_RESPONSE', content: 'looking' };
  const tool = { type: 'RUN_COMMAND', content: 'ls' };

  const preInvocation = (transcriptPath: string | undefined) => resolveAntigravityPreInvocation(
    antigravityCliAdapter.normalizeInput({
      conversationId: 'c', workspacePaths: ['/p'], invocationNum: 1, initialNumSteps: 0, transcriptPath,
    }),
  );

  it('records the prompt on the first model call of a turn', () => {
    const resolved = preInvocation(transcript(user));
    expect(resolved.submittedPrompt).toBe('fix the bug');
  });

  it('records nothing on a follow-up model call after a tool step', () => {
    expect(preInvocation(transcript(user, planner, tool)).submittedPrompt).toBeNull();
    expect(preInvocation(transcript(user, planner)).submittedPrompt).toBeNull();
  });

  it('records the next turn once its own user input is the newest node', () => {
    expect(preInvocation(transcript(user, planner, { ...user, content: '<USER_REQUEST>second ask</USER_REQUEST>' })).submittedPrompt).toBe('second ask');
  });

  it('still records the prompt when agy writes a non-conversational node (injected context) between the user input and the first model call', () => {
    expect(preInvocation(transcript(user, { type: 'EPHEMERAL_MESSAGE', content: 'past context' })).submittedPrompt).toBe('fix the bug');
  });

  it('records nothing when the transcript is missing or unreadable, so it can never bring back one prompt per model call', () => {
    expect(preInvocation(undefined).submittedPrompt).toBeNull();
    expect(preInvocation('/nonexistent/transcript.jsonl').submittedPrompt).toBeNull();
  });
});

// agy splits hook commands on spaces, so the installer writes the 8.3 short
// form of a Windows path that has one. The lookup ran `for %~I`, which cmd
// rejects at the command line, so it never shortened anything.
describe.skipIf(process.platform !== 'win32')('toSpaceFreePath on Windows', () => {
  it('returns the 8.3 short path Windows reports for a path with a space', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-short-'));
    try {
      const dir = join(root, 'with space');
      mkdirSync(dir);
      const file = join(dir, 'bun.exe');
      writeFileSync(file, '');
      const expected = spawnSync('powershell.exe', ['-NoProfile', '-Command',
        '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:P).ShortPath'],
        { encoding: 'utf-8', env: { ...process.env, P: file } }).stdout.trim();
      // A volume with 8.3 names disabled has no short form; the raw path comes back.
      // Windows paths compare case-insensitively; cmd and the COM object differ in case.
      expect(toSpaceFreePath(file).toLowerCase()).toBe((expected.includes(' ') ? file : expected).toLowerCase());
    } finally {
      removeTree(root, tmpdir());
    }
  });
});
