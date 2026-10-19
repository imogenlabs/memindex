import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

const repo = resolve(import.meta.dir, '../../..');
const scratch = join(repo, '.pp-scratch/precompact-tests');
mkdirSync(scratch, { recursive: true });

function fixture() {
  const root = mkdtempSync(join(scratch, 'case-'));
  const home = join(root, 'home');
  const data = join(root, 'data');
  mkdirSync(home, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ MEMINDEX_RUNTIME: 'worker', MEMINDEX_EXCLUDED_PROJECTS: '' }));
  return {
    root,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      MEMINDEX_DATA_DIR: data,
      MEMINDEX_RUNTIME: 'worker',
      MEMINDEX_INTERNAL: '0',
      MEMINDEX_TELEMETRY: '0',
    },
  };
}

async function outputOf(child: ReturnType<typeof Bun.spawn>, cleanOutput = false) {
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, stderr).toBe(0);
  if (cleanOutput) {
    expect(stderr).toBe('');
    expect(stdout).toBe('');
  }
  return stdout.trim().split('\n').pop() ?? '';
}

describe('Claude Code PreCompact hook registration', () => {
  for (const trigger of ['manual', 'auto']) {
    it(`routes ${trigger} compaction to a synchronous summarize hook`, async () => {
      const config = JSON.parse(readFileSync(join(repo, 'plugin/hooks/hooks.json'), 'utf8'));
      const hooks = (config.hooks.PreCompact ?? [])
        .filter((entry: { matcher?: string }) => !entry.matcher || new RegExp(`^(?:${entry.matcher})$`).test(trigger))
        .flatMap((entry: { hooks: Array<{ type: string; command: string; async?: boolean }> }) => entry.hooks);
      expect(hooks).toHaveLength(1);
      expect(hooks[0].type).toBe('command');
      expect(hooks[0].async).not.toBe(true);

      const { root, env } = fixture();
      const plugin = join(root, 'plugin');
      mkdirSync(join(plugin, 'scripts'), { recursive: true });
      const capture = join(root, 'captured.json');
      writeFileSync(join(plugin, 'scripts/worker-service.cjs'), '');
      writeFileSync(join(plugin, 'scripts/bun-runner.js'), `
        import fs from 'node:fs';
        fs.writeFileSync(process.env.CAPTURE, JSON.stringify({ args: process.argv.slice(2), input: JSON.parse(fs.readFileSync(0, 'utf8')) }));
      `);
      const payload = { session_id: 'before-compact', hook_event_name: 'PreCompact', trigger, transcript_path: join(root, 'transcript.jsonl'), cwd: root };
      await outputOf(Bun.spawn(['bash', '-c', hooks[0].command], {
        cwd: repo,
        env: { ...env, CLAUDE_PLUGIN_ROOT: plugin, CAPTURE: capture },
        stdin: new Blob([JSON.stringify(payload)]),
        stdout: 'pipe',
        stderr: 'pipe',
      }), true);
      const captured = JSON.parse(readFileSync(capture, 'utf8'));
      expect(captured.args).toEqual([join(plugin, 'scripts/worker-service.cjs'), 'hook', 'claude-code', 'summarize']);
      expect(captured.input).toEqual(payload);
    });
  }
});

// Fresh hook processes keep other suites' process-global module mocks and
// cached settings out. Only billing discovery and the HTTP nudge are replaced;
// adapter, transcript privacy filtering and durable spool are real.
async function summarizeScenario(scenario: string, text: string) {
  const { root, env } = fixture();
  const transcript = join(root, 'transcript.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'assistant-1', message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }] } }) + '\n');
  const source = `
    import { mock } from 'bun:test';
    const workerPath = ${JSON.stringify(join(repo, 'src/shared/worker-utils.ts'))};
    const workerExports = { ...await import(workerPath) };
    mock.module(workerPath, () => ({ ...workerExports, workerHttpRequest: async () => new Response('{}', { status: 202 }) }));
    const billingPath = ${JSON.stringify(join(repo, 'src/shared/observed-billing.ts'))};
    const billingExports = { ...await import(billingPath) };
    mock.module(billingPath, () => ({ ...billingExports, detectObservedBilling: () => 'max' }));
    const { claudeCodeAdapter } = await import(${JSON.stringify(join(repo, 'src/cli/adapters/claude-code.ts'))});
    const { summarizeHandler } = await import(${JSON.stringify(join(repo, 'src/cli/handlers/summarize.ts'))});
    const { HookSpool } = await import(${JSON.stringify(join(repo, 'src/shared/hook-spool.ts'))});
    const { settleHookSpoolNudges } = await import(${JSON.stringify(join(repo, 'src/cli/spool-hook-event.ts'))});
    const input = {
      ...claudeCodeAdapter.normalizeInput({ session_id: 'compact-session', cwd: ${JSON.stringify(root)}, transcript_path: ${JSON.stringify(transcript)}, hook_event_name: 'PreCompact', agent_id: ${scenario === 'subagent' ? "'subagent-1'" : 'undefined'} }),
      platform: 'claude-code', hookEventName: 'PreCompact',
    };
    const result = await summarizeHandler.execute(input);
    const beforeReturn = new HookSpool().entries();
    if (${JSON.stringify(scenario)} === 'duplicate') {
      await summarizeHandler.execute({ ...input, hookEventName: 'Stop' });
      await summarizeHandler.execute(input);
    }
    await settleHookSpoolNudges();
    console.log(JSON.stringify({ result, beforeReturn, entries: new HookSpool().entries() }));
  `;
  return JSON.parse(await outputOf(Bun.spawn([process.execPath, '-e', source], { cwd: repo, env, stdout: 'pipe', stderr: 'pipe' })));
}

describe('Claude Code pre-compaction summary capture', () => {
  it('durably saves the public assistant turn before returning', async () => {
    const captured = await summarizeScenario('capture', 'Continue from this step. <private>secret</private>');
    expect(captured.result).toMatchObject({ continue: true, exitCode: 0 });
    expect(captured.beforeReturn).toHaveLength(1);
    expect(captured.beforeReturn[0]).toMatchObject({
      kind: 'summarize',
      payload: { contentSessionId: 'compact-session', platformSource: 'claude', lastAssistantMessage: 'Continue from this step.', observedModel: 'claude-test', observedBilling: 'max', turnId: 'assistant-1' },
    });
  });

  it('collapses queued Stop and repeated PreCompact captures into one durable request', async () => {
    const captured = await summarizeScenario('duplicate', 'Continue from this step.');
    expect(captured.entries).toHaveLength(1);
    expect(captured.entries[0].payload.lastAssistantMessage).toBe('Continue from this step.');
    expect(captured.entries[0].enqueuedAtEpochMs).toBe(captured.beforeReturn[0].enqueuedAtEpochMs);
  });

  it('does not queue a private-only assistant turn', async () => {
    const captured = await summarizeScenario('private', '<private>secret</private>');
    expect(captured.result).toMatchObject({ continue: true, exitCode: 0 });
    expect(captured.entries).toEqual([]);
  });

  it('does not queue a subagent summary', async () => {
    const captured = await summarizeScenario('subagent', 'Subagent result');
    expect(captured.result).toMatchObject({ continue: true, exitCode: 0 });
    expect(captured.entries).toEqual([]);
  });
});
