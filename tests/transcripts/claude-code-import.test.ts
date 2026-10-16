import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { settleHookSpoolNudges } from '../../src/cli/spool-hook-event.js';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import { readClaudeCodeSession, findClaudeCodeSessions } from '../../src/services/transcripts/claude-code-transcript.js';
import {
  defaultTranscriptImportDeps,
  parseTranscriptImportArgs,
  isPromptSkippedByWorker,
  promptKey,
  runTranscriptImport,
  type ImportLedger,
  type RecordedSession,
  type TranscriptImportDeps,
  type TranscriptImportOptions,
} from '../../src/services/transcripts/claude-code-import.js';
import { getProjectContext } from '../../src/utils/project-name.js';

const SESSION = '11111111-2222-3333-4444-555555555555';
const CLOCK = Date.parse('2026-10-15T12:00:00Z');
const roots: string[] = [];
const originalDataDir = process.env.MEMINDEX_DATA_DIR;
const originalProjectDir = process.env.CLAUDE_PROJECT_DIR;

afterEach(async () => {
  await settleHookSpoolNudges();
  if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = originalDataDir;
  if (originalProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = originalProjectDir;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'memindex-transcript-import-'));
  roots.push(root);
  return root;
}

const at = (minute: number) => `2026-10-14T11:${String(minute).padStart(2, '0')}:00.000Z`;

/** A Claude Code project folder holding one session with two turns and one subagent. */
function writeFixture(root: string): { projectsDir: string; projectDir: string; workDir: string } {
  const workDir = join(root, 'work', 'my-repo');
  mkdirSync(join(workDir, 'src'), { recursive: true });
  const projectsDir = join(root, 'claude', 'projects');
  const projectDir = join(projectsDir, '-work-my-repo');
  const subagents = join(projectDir, SESSION, 'subagents');
  mkdirSync(subagents, { recursive: true });

  const base = { sessionId: SESSION, cwd: workDir, isSidechain: false, userType: 'external' };
  const main = [
    { type: 'permission-mode', permissionMode: 'default', sessionId: SESSION },
    { ...base, type: 'user', timestamp: at(0), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Fix the parser' } },
    { ...base, type: 'assistant', timestamp: at(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: `${workDir}/a.ts` } }] } },
    { ...base, type: 'user', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_read', content: 'file body' }] }, toolUseResult: { type: 'text', file: { filePath: `${workDir}/a.ts` } } },
    // A task notification and hook feedback are written as user lines, but no hook fired for them.
    { ...base, type: 'user', timestamp: at(3), origin: { kind: 'task-notification' }, promptSource: 'system', message: { role: 'user', content: '<task-notification>done</task-notification>' } },
    { ...base, type: 'user', timestamp: at(3), isMeta: true, message: { role: 'user', content: 'Stop hook feedback: blocked' } },
    { ...base, cwd: join(workDir, 'src'), type: 'assistant', timestamp: at(4), message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: 'false' } }] } },
    { ...base, type: 'user', timestamp: at(5), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash', is_error: true, content: 'Exit code 1' }] }, toolUseResult: 'Error: Exit code 1' },
    { ...base, type: 'assistant', timestamp: at(9), message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: 'Parser fixed.' }] } },
    { ...base, type: 'user', timestamp: at(30), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Now add tests' } },
    { ...base, type: 'assistant', timestamp: at(31), message: { id: 'm4', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_task', name: 'Task', input: { prompt: 'write tests' } }] } },
    { ...base, type: 'user', timestamp: at(40), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_task', content: 'tests written' }] } },
    { ...base, type: 'assistant', timestamp: at(41), message: { id: 'm5', role: 'assistant', content: [{ type: 'text', text: 'Tests added.' }] } },
    'not json at all',
  ];
  writeFileSync(join(projectDir, `${SESSION}.jsonl`), main.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n');

  const agentBase = { ...base, cwd: join(root, 'worktrees', 'agent-x'), isSidechain: true, agentId: 'abc123' };
  const agent = [
    { ...agentBase, type: 'user', timestamp: at(32), message: { role: 'user', content: 'write tests' } },
    { ...agentBase, type: 'assistant', timestamp: at(33), message: { id: 's1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_write', name: 'Write', input: { file_path: 't.ts', content: 'x' } }] } },
    { ...agentBase, type: 'user', timestamp: at(34), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_write', content: 'ok' }] }, toolUseResult: { type: 'create' } },
    { ...agentBase, type: 'assistant', timestamp: at(35), message: { id: 's2', role: 'assistant', content: [{ type: 'text', text: 'subagent done' }] } },
  ];
  writeFileSync(join(subagents, 'agent-abc123.jsonl'), agent.map(line => JSON.stringify(line)).join('\n') + '\n');
  writeFileSync(join(subagents, 'agent-abc123.meta.json'), JSON.stringify({ agentType: 'general-purpose' }));
  return { projectsDir, projectDir, workDir };
}

interface FakeWorker {
  deps: TranscriptImportDeps;
  prompts: NormalizedHookInput[];
  toolUses: NormalizedHookInput[];
  summaries: NormalizedHookInput[];
  lines: string[];
  stored: Map<string, RecordedSession>;
  ledgers: Map<string, ImportLedger>;
  sleeps: number[];
  clock: number;
  ensureWorkerCalls: number;
}

/** Stands in for the worker: records what is sent and answers the read API from it. */
function fakeWorker(overrides: Partial<TranscriptImportDeps> = {}): FakeWorker {
  const worker: FakeWorker = {
    prompts: [], toolUses: [], summaries: [], lines: [], stored: new Map(), ledgers: new Map(), sleeps: [],
    clock: CLOCK, ensureWorkerCalls: 0,
    deps: undefined as unknown as TranscriptImportDeps,
  };
  const recordFor = (sessionId: string): RecordedSession => {
    let recorded = worker.stored.get(sessionId);
    if (!recorded) {
      recorded = { prompts: [], toolUseIds: new Set(), hasObservations: false };
      worker.stored.set(sessionId, recorded);
    }
    return recorded;
  };
  worker.deps = {
    async sendPrompt(input) {
      worker.prompts.push(input);
      worker.clock += 5;
      // Like session init: an all-private prompt is accepted and never stored.
      if (isPromptSkippedByWorker(input.prompt ?? '')) return;
      recordFor(input.sessionId).prompts.push({ text: promptKey(input.prompt ?? ''), createdAtEpochMs: worker.clock });
    },
    async sendToolUse(input) {
      worker.toolUses.push(input);
      if (input.toolUseId) recordFor(input.sessionId).toolUseIds.add(input.toolUseId);
    },
    async sendSummary(input) {
      worker.summaries.push(input);
    },
    async readRecorded(sessionId) {
      const recorded = recordFor(sessionId);
      return { prompts: [...recorded.prompts], toolUseIds: new Set(recorded.toolUseIds), hasObservations: recorded.hasObservations };
    },
    readLedger: sessionId => {
      const ledger = worker.ledgers.get(sessionId);
      return ledger ? { prompts: [...ledger.prompts], summaries: [...ledger.summaries] } : { prompts: [], summaries: [] };
    },
    saveLedger: (sessionId, ledger) => { worker.ledgers.set(sessionId, { prompts: [...ledger.prompts], summaries: [...ledger.summaries] }); },
    usesServerRuntime: () => false,
    pendingSpoolFor: () => 0,
    now: () => worker.clock,
    async backlog() { return 0; },
    async ensureWorker() { worker.ensureWorkerCalls++; return true; },
    async sleep(ms) { worker.sleeps.push(ms); worker.clock += ms; },
    log(line) { worker.lines.push(line); },
    projectOf: dir => getProjectContext(dir).primary,
    shouldTrack: () => true,
    isDropped: () => false,
    ...overrides,
  };
  return worker;
}

const stored = (text: string, createdAtEpochMs: number) => ({ text: promptKey(text), createdAtEpochMs });

const options = (projectDir: string, extra: Partial<TranscriptImportOptions> = {}): TranscriptImportOptions => ({
  sinceMs: null, untilMs: null, projectDir, dryRun: false, ...extra,
});

describe('Claude Code transcript parsing', () => {
  it('reads prompts people typed, paired tool uses and assistant text, with subagent tool uses in time order', async () => {
    const root = tempRoot();
    const { projectsDir, workDir } = writeFixture(root);
    const [files] = findClaudeCodeSessions(projectsDir);
    expect(files.sessionId).toBe(SESSION);
    expect(files.subagentPaths).toHaveLength(1);

    const session = await readClaudeCodeSession(files);
    expect(session.projectDir).toBe(workDir);
    const summary = session.events.map(event =>
      event.kind === 'prompt' ? `prompt:${event.text}`
        : event.kind === 'tool' ? `tool:${event.toolName}:${event.agentId ?? '-'}`
          : `text:${event.text}`);
    expect(summary).toEqual([
      'prompt:Fix the parser',
      'tool:Read:-',
      'tool:Bash:-',
      'text:Parser fixed.',
      'prompt:Now add tests',
      'tool:Write:abc123',
      'tool:Task:-',
      'text:Tests added.',
    ]);

    const tools = session.events.filter(event => event.kind === 'tool');
    const read = tools.find(event => event.toolName === 'Read')!;
    expect(read.toolResponse).toEqual({ type: 'text', file: { filePath: `${workDir}/a.ts` } });
    const bash = tools.find(event => event.toolName === 'Bash')!;
    expect(bash.failed).toBe(true);
    expect(bash.error).toBe('Exit code 1');
    const write = tools.find(event => event.toolName === 'Write')!;
    expect(write.agentType).toBe('general-purpose');
  });

  it('takes the projects folder or a single project folder', () => {
    const root = tempRoot();
    const { projectsDir, projectDir } = writeFixture(root);
    expect(findClaudeCodeSessions(projectsDir).map(files => files.sessionId)).toEqual([SESSION]);
    expect(findClaudeCodeSessions(projectDir).map(files => files.sessionId)).toEqual([SESSION]);
  });
});

describe('transcript import arguments', () => {
  it('parses the window, folder and dry-run, and refuses a bad time', () => {
    const parsed = parseTranscriptImportArgs(['--since', '2026-10-14T10:54:00Z', '--until', '2026-10-15T15:45:00Z', '--project-dir', '/x', '--dry-run']);
    expect(parsed).toEqual({ sinceMs: Date.parse('2026-10-14T10:54:00Z'), untilMs: Date.parse('2026-10-15T15:45:00Z'), projectDir: '/x', dryRun: true });
    expect(typeof parseTranscriptImportArgs(['--since', 'yesterday'])).toBe('string');
    expect(typeof parseTranscriptImportArgs(['--since', '2026-10-15T00:00:00Z', '--until', '2026-10-14T00:00:00Z'])).toBe('string');
    expect(typeof parseTranscriptImportArgs(['--bogus'])).toBe('string');
  });
});

describe('transcript import replay', () => {
  it('sends every turn the way the hooks did', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    const result = await runTranscriptImport(options(projectsDir), worker.deps);

    expect(result.error).toBeUndefined();
    expect(worker.prompts.map(input => input.prompt)).toEqual(['Fix the parser', 'Now add tests']);
    expect(worker.toolUses.map(input => input.toolUseId)).toEqual(['toolu_read', 'toolu_bash', 'toolu_write', 'toolu_task']);
    expect(worker.summaries.map(input => input.lastAssistantMessage)).toEqual(['Parser fixed.', 'Tests added.']);
    expect(result).toMatchObject({ prompts: 2, toolUses: 4, summaries: 2, sessionsWithWork: 1, alreadyRecorded: 0 });

    const bash = worker.toolUses.find(input => input.toolUseId === 'toolu_bash')!;
    expect(bash.toolResponse).toEqual({ error: 'Exit code 1', is_interrupt: false });
    const write = worker.toolUses.find(input => input.toolUseId === 'toolu_write')!;
    expect(write).toMatchObject({ agentId: 'abc123', agentType: 'general-purpose' });
    expect(worker.prompts.every(input => input.platform === 'claude-code' && input.sessionId === SESSION)).toBe(true);
    expect(worker.lines.some(line => line.includes('2 prompts, 4 tool uses, 2 summaries sent'))).toBe(true);
    expect(worker.ensureWorkerCalls).toBe(1);
  });

  it('replays only events whose time falls inside --since and --until', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    const result = await runTranscriptImport(options(projectsDir, {
      sinceMs: Date.parse(at(1)),
      untilMs: Date.parse(at(34)),
    }), worker.deps);

    // The first prompt (11:00) is before the window, so neither it nor its summary is sent;
    // the second prompt is inside, its summary (11:41) is after the window.
    expect(worker.prompts.map(input => input.prompt)).toEqual(['Now add tests']);
    expect(worker.toolUses.map(input => input.toolUseId)).toEqual(['toolu_read', 'toolu_bash', 'toolu_write']);
    expect(worker.summaries).toHaveLength(0);
    expect(result).toMatchObject({ prompts: 1, toolUses: 3, summaries: 0 });
  });

  it('skips sessions whose files were last written before --since', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    const result = await runTranscriptImport(options(projectsDir, { sinceMs: Date.now() + 60_000 }), worker.deps);
    expect(result.sessionsScanned).toBe(0);
    expect(worker.prompts.length + worker.toolUses.length + worker.summaries.length).toBe(0);
  });

  it('dry-run sends nothing, starts no worker and lists what it would send', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const refuse = async () => { throw new Error('dry-run must not send'); };
    const worker = fakeWorker({ sendPrompt: refuse, sendToolUse: refuse, sendSummary: refuse });
    const result = await runTranscriptImport(options(projectsDir, { dryRun: true }), worker.deps);

    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ prompts: 2, toolUses: 4, summaries: 2 });
    expect(worker.ensureWorkerCalls).toBe(0);
    expect(worker.lines.filter(line => line.startsWith('Session '))).toHaveLength(1);
    expect(worker.lines.filter(line => line.trimStart().startsWith('prompt'))).toHaveLength(2);
    expect(worker.lines.filter(line => line.trimStart().startsWith('tool use'))).toHaveLength(4);
    expect(worker.lines.some(line => line.includes('toolu_write') && line.includes('subagent general-purpose'))).toBe(true);
  });

  it('dry-run still previews when the worker cannot be asked', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker({ readRecorded: async () => null });
    const result = await runTranscriptImport(options(projectsDir, { dryRun: true }), worker.deps);
    expect(result.error).toBeUndefined();
    expect(result.prompts).toBe(2);
    expect(worker.prompts).toHaveLength(0);
  });

  it('a real run stops, sending nothing, when it cannot read what is already stored', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker({ readRecorded: async () => null });
    const result = await runTranscriptImport(options(projectsDir), worker.deps);
    expect(result.error).toContain('could not read');
    expect(worker.prompts.length + worker.toolUses.length + worker.summaries.length).toBe(0);
  });

  it('a second run sends nothing new', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    await runTranscriptImport(options(projectsDir), worker.deps);
    const sent = [worker.prompts.length, worker.toolUses.length, worker.summaries.length];

    const again = await runTranscriptImport(options(projectsDir), worker.deps);
    expect([worker.prompts.length, worker.toolUses.length, worker.summaries.length]).toEqual(sent);
    expect(again).toMatchObject({ prompts: 0, toolUses: 0, summaries: 0, sessionsWithWork: 0, alreadyRecorded: 6 });
  });

  it('fills in only what live capture missed', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    worker.stored.set(SESSION, { prompts: [stored('Fix the parser', 1_000)], toolUseIds: new Set(['toolu_read']), hasObservations: true });
    const result = await runTranscriptImport(options(projectsDir), worker.deps);

    expect(worker.prompts.map(input => input.prompt)).toEqual(['Now add tests']);
    expect(worker.toolUses.map(input => input.toolUseId)).toEqual(['toolu_bash', 'toolu_write', 'toolu_task']);
    // The turn captured live already has its summary.
    expect(worker.summaries.map(input => input.lastAssistantMessage)).toEqual(['Tests added.']);
    expect(result.alreadyRecorded).toBe(2);
  });

  it('leaves alone the live turns of a session stored before tool uses were indexed', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    worker.stored.set(SESSION, { prompts: [stored('Fix the parser', 1_000)], toolUseIds: new Set(), hasObservations: true });
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.toolUses.map(input => input.toolUseId)).toEqual(['toolu_write', 'toolu_task']);
  });

  it('sends the tool uses of a turn whose capture stopped before any was stored', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    worker.stored.set(SESSION, { prompts: [stored('Fix the parser', 1_000)], toolUseIds: new Set(), hasObservations: false });
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.toolUses.map(input => input.toolUseId)).toEqual(['toolu_read', 'toolu_bash', 'toolu_write', 'toolu_task']);
  });

  it('files a missing tool use under its own stored prompt, not the newest one', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    worker.stored.set(SESSION, {
      prompts: [stored('Fix the parser', CLOCK - 60_000), stored('Now add tests', CLOCK - 30_000)],
      toolUseIds: new Set(['toolu_read', 'toolu_write', 'toolu_task']),
      hasObservations: true,
    });
    const result = await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.prompts).toHaveLength(0);
    expect(worker.toolUses.map(input => [input.toolUseId, input.spoolAtEpochMs])).toEqual([['toolu_bash', CLOCK - 59_999]]);
    // Both turns were captured live, so their summaries were too.
    expect(worker.summaries).toHaveLength(0);
    expect(result.alreadyRecorded).toBe(5);
  });

  it('requests the summary an interrupted import still owed, once', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    await runTranscriptImport(options(projectsDir), worker.deps);
    // As if the first run stopped after recording the first prompt but before its summary.
    const ledger = worker.ledgers.get(SESSION)!;
    ledger.summaries = ledger.summaries.slice(1);
    worker.summaries.length = 0;

    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.summaries.map(input => input.lastAssistantMessage)).toEqual(['Parser fixed.']);
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.summaries).toHaveLength(1);
  });

  it('resends a prompt an import meant to send but the worker never recorded', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    await runTranscriptImport(options(projectsDir), worker.deps);
    const firstUuid = worker.ledgers.get(SESSION)!.prompts[0];
    worker.stored.get(SESSION)!.prompts.shift();
    worker.prompts.length = 0;
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.prompts.map(input => input.prompt)).toEqual(['Fix the parser']);
    expect(worker.ledgers.get(SESSION)!.prompts).toContain(firstUuid);
  });

  it('spaces out two identical prompts so the worker does not take the second for a retry', async () => {
    const root = tempRoot();
    const { projectsDir, projectDir } = writeFixture(root);
    const path = join(projectDir, `${SESSION}.jsonl`);
    writeFileSync(path, readFileSync(path, 'utf8').replace('Now add tests', 'Fix the parser'));
    const worker = fakeWorker();
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.prompts.map(input => input.prompt)).toEqual(['Fix the parser', 'Fix the parser']);
    expect(worker.sleeps.some(ms => ms > 10_000)).toBe(true);
    expect(worker.summaries).toHaveLength(2);

    const again = await runTranscriptImport(options(projectsDir), worker.deps);
    expect(again.prompts).toBe(0);
  });

  it('files a later stored turn\'s missing tool uses under it while an earlier missing turn is added', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker();
    worker.stored.set(SESSION, {
      prompts: [stored('Now add tests', CLOCK - 30_000)],
      toolUseIds: new Set(['toolu_task']),
      hasObservations: true,
    });
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.prompts.map(input => input.prompt)).toEqual(['Fix the parser']);
    const spooledAt = Object.fromEntries(worker.toolUses.map(input => [input.toolUseId, input.spoolAtEpochMs]));
    expect(spooledAt).toEqual({ toolu_read: undefined, toolu_bash: undefined, toolu_write: CLOCK - 29_999 });
    expect(worker.summaries.map(input => [input.lastAssistantMessage, input.turnId !== undefined])).toEqual([['Parser fixed.', true]]);
  });

  it('waits out the repeat window of an identical prompt memory saved moments ago', async () => {
    const root = tempRoot();
    const { projectsDir, projectDir } = writeFixture(root);
    const path = join(projectDir, `${SESSION}.jsonl`);
    writeFileSync(path, readFileSync(path, 'utf8').replace('Now add tests', 'Fix the parser'));
    const worker = fakeWorker();
    worker.stored.set(SESSION, { prompts: [stored('Fix the parser', CLOCK - 2_000)], toolUseIds: new Set(), hasObservations: false });
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.prompts).toHaveLength(1);
    expect(worker.sleeps).toContain(9_000);
  });

  it('a windowed re-run does not let an earlier same-text turn take the imported turn\'s row', async () => {
    const root = tempRoot();
    const { projectsDir, projectDir } = writeFixture(root);
    const path = join(projectDir, `${SESSION}.jsonl`);
    writeFileSync(path, readFileSync(path, 'utf8').replace('Now add tests', 'Fix the parser'));
    const worker = fakeWorker();
    const window = options(projectsDir, { sinceMs: Date.parse(at(20)) });
    await runTranscriptImport(window, worker.deps);
    expect(worker.prompts).toHaveLength(1);
    const again = await runTranscriptImport(window, worker.deps);
    expect(again.prompts).toBe(0);
    expect(worker.prompts).toHaveLength(1);
  });

  it('lets the worker take a turn\'s queued events before the next prompt is saved', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    // A worker that takes spool entries only while the import waits, and files
    // each under the newest prompt saved when it takes it (the worst case).
    const pending: Array<{ id: string; sessionId: string }> = [];
    const filedUnder = new Map<string, number>();
    const worker = fakeWorker();
    const drain = () => {
      for (const entry of pending.splice(0)) {
        filedUnder.set(entry.id, worker.stored.get(entry.sessionId)?.prompts.length ?? 0);
      }
    };
    Object.assign(worker.deps, {
      async sendToolUse(input: NormalizedHookInput) {
        worker.toolUses.push(input);
        pending.push({ id: input.toolUseId!, sessionId: input.sessionId });
      },
      async sendSummary(input: NormalizedHookInput) {
        worker.summaries.push(input);
        pending.push({ id: `summary:${input.lastAssistantMessage}`, sessionId: input.sessionId });
      },
      pendingSpoolFor: (sessionId: string) => pending.filter(entry => entry.sessionId === sessionId).length,
      async sleep(ms: number) { worker.sleeps.push(ms); worker.clock += ms; drain(); },
    });
    await runTranscriptImport(options(projectsDir), worker.deps);
    drain();

    expect(Object.fromEntries(filedUnder)).toEqual({
      toolu_read: 1,
      toolu_bash: 1,
      'summary:Parser fixed.': 1,
      toolu_write: 2,
      toolu_task: 2,
      'summary:Tests added.': 2,
    });
  });

  it('a re-run sends nothing for a prompt the worker skipped because it was all private', async () => {
    const root = tempRoot();
    const { projectsDir, projectDir } = writeFixture(root);
    const path = join(projectDir, `${SESSION}.jsonl`);
    writeFileSync(path, readFileSync(path, 'utf8').replace('Fix the parser', '<private>the deploy key</private>'));
    const worker = fakeWorker();
    // The worker stores no tool-use rows under a private prompt either.
    const privateTools = new Set(['toolu_read', 'toolu_bash']);
    const recordTool = worker.deps.sendToolUse;
    worker.deps.sendToolUse = async input => {
      if (privateTools.has(input.toolUseId!)) worker.toolUses.push(input);
      else await recordTool(input);
    };
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.prompts.map(input => input.prompt)).toEqual(['<private>the deploy key</private>', 'Now add tests']);
    // Nothing run or said under the private prompt is sent.
    expect(worker.toolUses.map(input => input.toolUseId)).toEqual(['toolu_write', 'toolu_task']);
    expect(worker.summaries.map(input => input.lastAssistantMessage)).toEqual(['Tests added.']);
    const sent = [worker.prompts.length, worker.toolUses.length, worker.summaries.length];

    const again = await runTranscriptImport(options(projectsDir), worker.deps);
    expect([worker.prompts.length, worker.toolUses.length, worker.summaries.length]).toEqual(sent);
    expect(again).toMatchObject({ prompts: 0, toolUses: 0, summaries: 0 });
  });

  it('pairs a stored prompt with the same-text turn nearest its time', async () => {
    const root = tempRoot();
    const workDir = join(root, 'repo');
    mkdirSync(workDir, { recursive: true });
    const projectDir = join(root, 'projects', '-repo');
    mkdirSync(projectDir, { recursive: true });
    const base = { sessionId: SESSION, cwd: workDir, isSidechain: false };
    const turn = (minute: number, text: string, reply: string) => [
      { ...base, type: 'user', timestamp: at(minute), uuid: `u${minute}`, origin: { kind: 'human' }, message: { role: 'user', content: text } },
      { ...base, type: 'assistant', timestamp: at(minute + 1), message: { id: `m${minute}`, role: 'assistant', content: [{ type: 'text', text: reply }] } },
    ];
    const lines = [...turn(0, 'yes', 'first'), ...turn(10, 'go on', 'second'), ...turn(20, 'yes', 'third')];
    writeFileSync(join(projectDir, `${SESSION}.jsonl`), lines.map(line => JSON.stringify(line)).join('\n') + '\n');

    // Only the last "yes" was captured live, a second after it was typed.
    const worker = fakeWorker();
    worker.stored.set(SESSION, { prompts: [stored('yes', Date.parse(at(20)) + 1_000)], toolUseIds: new Set(), hasObservations: false });
    const result = await runTranscriptImport(options(projectDir), worker.deps);

    expect(worker.prompts.map(input => input.prompt)).toEqual(['yes', 'go on']);
    expect(worker.summaries.map(input => input.lastAssistantMessage)).toEqual(['first', 'second']);
    expect(result.outOfOrder).toBe(2);
    expect(worker.lines.filter(line => line.includes('numbered after them'))).toHaveLength(2);
  });

  it('refuses to import when the hooks send to the hosted server', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker({ usesServerRuntime: () => true });
    const result = await runTranscriptImport(options(projectsDir), worker.deps);
    expect(result.error).toContain('hosted server');
    expect(worker.prompts.length + worker.toolUses.length + worker.summaries.length).toBe(0);
  });

  it('waits while the worker has a backlog', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const backlogs = [500, 300, 0];
    const worker = fakeWorker({
      backlog: async () => backlogs.length > 1 ? backlogs.shift()! : backlogs[0],
    });
    await runTranscriptImport(options(projectsDir), worker.deps);
    expect(worker.sleeps).toHaveLength(2);
    expect(worker.lines.some(line => line.includes('waiting for the worker'))).toBe(true);
  });

  it('skips sessions in folders MemIndex does not track', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const worker = fakeWorker({ shouldTrack: () => false });
    const result = await runTranscriptImport(options(projectsDir), worker.deps);
    expect(result.sessionsExcluded).toBe(1);
    expect(worker.prompts).toHaveLength(0);
  });
});

describe('transcript import project', () => {
  it('keys every event on the folder the session started in, as the hooks do', async () => {
    const root = tempRoot();
    const { projectsDir, workDir } = writeFixture(root);
    process.env.CLAUDE_PROJECT_DIR = join(root, 'the-shell-the-import-runs-in');
    const worker = fakeWorker();
    await runTranscriptImport(options(projectsDir), worker.deps);

    // A later `cd src` and a subagent's own worktree do not move the project.
    const cwds = new Set([...worker.prompts, ...worker.toolUses, ...worker.summaries].map(input => input.cwd));
    expect([...cwds]).toEqual([workDir]);
    expect(getProjectContext([...cwds][0]).primary).toBe(getProjectContext(workDir).primary);
    expect(process.env.CLAUDE_PROJECT_DIR).toBe(join(root, 'the-shell-the-import-runs-in'));
  });

  it('a turn end reaches the hook spool through the live summarize handler with that turn\'s reply', async () => {
    const root = tempRoot();
    const { projectsDir } = writeFixture(root);
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    process.env.MEMINDEX_DATA_DIR = dataDir;
    const live = defaultTranscriptImportDeps();
    const worker = fakeWorker({ sendSummary: live.sendSummary });
    await runTranscriptImport(options(projectsDir, { sinceMs: Date.parse(at(0)), untilMs: Date.parse(at(9)) }), worker.deps);

    const spoolDir = join(dataDir, 'state', 'hook-spool');
    const entries = readdirSync(spoolDir).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(spoolDir, name), 'utf8')));
    expect(entries.map(entry => [entry.kind, entry.payload.lastAssistantMessage])).toEqual([['summarize', 'Parser fixed.']]);
    expect(entries[0].payload.contentSessionId).toBe(SESSION);
  });

  it('a tool use reaches the hook spool through the live observation handler', async () => {
    const root = tempRoot();
    const { projectsDir, workDir } = writeFixture(root);
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    process.env.MEMINDEX_DATA_DIR = dataDir;
    const live = defaultTranscriptImportDeps();
    const worker = fakeWorker({ sendToolUse: live.sendToolUse });
    await runTranscriptImport(options(projectsDir, {
      sinceMs: Date.parse(at(2)),
      untilMs: Date.parse(at(2)),
    }), worker.deps);

    const spoolDir = join(dataDir, 'state', 'hook-spool');
    const files = readdirSync(spoolDir).filter(name => name.endsWith('.json'));
    expect(files).toHaveLength(1);
    const entry = JSON.parse(readFileSync(join(spoolDir, files[0]), 'utf8'));
    expect(entry.kind).toBe('observation');
    expect(entry.payload).toMatchObject({
      contentSessionId: SESSION,
      platformSource: 'claude',
      toolName: 'Read',
      toolUseId: 'toolu_read',
      cwd: workDir,
    });
  });
});
