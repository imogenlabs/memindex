import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import { describeEstimate, estimateWriterCost } from '../../src/services/transcripts/chats/cost.js';
import { findCodexSessions, parseCodexRollout } from '../../src/services/transcripts/chats/codex.js';
import { findGeminiSessions, parseGeminiChat } from '../../src/services/transcripts/chats/gemini.js';
import { CODEX_SOURCE, CHAT_SOURCES, GEMINI_SOURCE, chatSourceFor } from '../../src/services/transcripts/chats/sources.js';
import {
  isPromptSkippedByWorker,
  promptKey,
  runTranscriptImport,
  type ImportLedger,
  type RecordedSession,
  type TranscriptImportDeps,
  type TranscriptImportOptions,
} from '../../src/services/transcripts/claude-code-import.js';
import { formatChatReport, parseChatArgs } from '../../src/npx-cli/commands/chat-import.js';

const roots: string[] = [];
const originalProjectDir = process.env.CLAUDE_PROJECT_DIR;
afterEach(() => {
  if (originalProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = originalProjectDir;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-chat-import-'));
  roots.push(root);
  return root;
};

const SESSION = '019d5be3-3901-7502-ab3b-9983859d8872';
const at = (minute: number) => `2026-10-14T11:${String(minute).padStart(2, '0')}:00.000Z`;
const jsonl = (lines: unknown[]) => lines.map(line => JSON.stringify(line)).join('\n') + '\n';

// Shaped like a current Codex CLI rollout: completed items, raw conversation records, tool calls with outputs.
const codexLines = (cwd: string) => [
  { timestamp: at(0), type: 'session_meta', payload: { id: SESSION, cwd } },
  { timestamp: at(0), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\n\n<INSTRUCTIONS>be nice</INSTRUCTIONS>' }] } },
  { timestamp: at(1), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'item-1', content: [{ type: 'text', text: 'Which database should the importer use?' }] } } },
  { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Which database should the importer use?' }] } },
  { timestamp: at(2), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["rg","sqlite"]}', call_id: 'call_1' } },
  { timestamp: at(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'src/db.ts: sqlite' }] } },
  { timestamp: at(4), type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'ls -la', call_id: 'call_2' } },
  { timestamp: at(5), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call_2', output: 'aborted by user after 0.1s' } },
  { timestamp: at(6), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'item-2', content: [{ type: 'Text', text: 'Decision: we use SQLite, because the worker already ships it.' }] } } },
  'not json',
  { timestamp: at(7), type: 'event_msg', payload: { type: 'token_count', info: {} } },
];

describe('Codex CLI rollouts', () => {
  it('reads what a person asked, the tool calls with their output, and the answer; leaves out injected instructions', () => {
    const lines = codexLines('/work/shop').map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n');
    const session = parseCodexRollout(lines, 'fallback', '/x/rollout.jsonl');
    expect(session).toMatchObject({ sessionId: SESSION, projectDir: '/work/shop' });
    const prompts = session.events.filter(event => event.kind === 'prompt');
    expect(prompts.map(event => event.kind === 'prompt' && event.text)).toEqual(['Which database should the importer use?']);
    const tools = session.events.filter(event => event.kind === 'tool');
    expect(tools).toMatchObject([
      { toolUseId: 'call_1', toolName: 'shell', toolInput: { command: ['rg', 'sqlite'] }, toolResponse: 'src/db.ts: sqlite', interrupted: false },
      { toolUseId: 'call_2', toolName: 'exec', toolInput: 'ls -la', interrupted: true },
    ]);
    const answers = session.events.filter(event => event.kind === 'assistant');
    expect(answers).toMatchObject([{ messageId: 'item-2', text: 'Decision: we use SQLite, because the worker already ships it.' }]);
    expect(session.events.map(event => event.timestampMs)).toEqual([...session.events.map(event => event.timestampMs)].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });

  it('leaves out a call that has no output yet, so a later import sends it whole', () => {
    const text = jsonl([
      { timestamp: at(0), type: 'session_meta', payload: { id: SESSION, cwd: '/work/shop' } },
      { timestamp: at(1), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{}', call_id: 'running' } },
    ]);
    expect(parseCodexRollout(text, 'f', '/x').events).toEqual([]);
  });

  it('keeps older turns when a resumed session also holds newer completed items', () => {
    const text = jsonl([
      { timestamp: at(0), type: 'session_meta', payload: { id: SESSION, cwd: '/work/shop' } },
      { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First question' }] } },
      { timestamp: at(5), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'i1', content: [{ type: 'text', text: 'Second question' }] } } },
      { timestamp: at(5), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Second question' }] } },
    ]);
    const prompts = parseCodexRollout(text, 'f', '/x').events.filter(event => event.kind === 'prompt');
    expect(prompts.map(event => event.kind === 'prompt' && event.text)).toEqual(['First question', 'Second question']);
  });

  it('reads the older shape, with only conversation records', () => {
    const text = jsonl([
      { timestamp: at(0), type: 'session_meta', payload: { id: SESSION, cwd: '/work/shop' } },
      { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/work</cwd>\n</environment_context>' }] } },
      { timestamp: at(2), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a retry' }] } },
      { timestamp: at(3), type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'a1', content: [{ type: 'output_text', text: 'Added.' }] } },
    ]);
    const session = parseCodexRollout(text, 'fallback', '/x');
    expect(session.events.map(event => event.kind)).toEqual(['prompt', 'assistant']);
  });

  it('falls back to completed command, file and tool items when the file has no call records', () => {
    const text = jsonl([
      { timestamp: at(0), type: 'session_meta', payload: { id: SESSION, cwd: 'file:///work/shop' } },
      { timestamp: at(1), type: 'event_msg', payload: { type: 'user_message', message: 'Run the tests' } },
      { timestamp: at(2), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'exec-1', command: ['/bin/zsh', '-lc', 'npm test'], cwd: 'file:///work/shop', aggregated_output: '3 failed', exit_code: 1, stderr: 'boom' } } },
      { timestamp: at(3), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: 'exec-2', changes: { '/work/shop/a.ts': { type: 'add' } }, status: 'completed', stdout: 'ok' } } },
      { timestamp: at(4), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', id: 'exec-3', server: 'mcp-search', tool: 'smart_search', arguments: { query: 'x' }, status: 'completed', result: 'found' } } },
    ]);
    const session = parseCodexRollout(text, 'fallback', '/x');
    expect(session.projectDir).toBe('/work/shop');
    expect(session.events.filter(event => event.kind === 'tool')).toMatchObject([
      { toolUseId: 'exec-1', toolName: 'shell', toolInput: { command: '/bin/zsh -lc npm test' }, failed: true, error: 'boom' },
      { toolUseId: 'exec-2', toolName: 'apply_patch' },
      { toolUseId: 'exec-3', toolName: 'mcp-search__smart_search', toolResponse: 'found' },
    ]);
  });

  it('finds rollout files under date folders', () => {
    const root = tempRoot();
    mkdirSync(join(root, '2026', '10', '14'), { recursive: true });
    writeFileSync(join(root, '2026', '10', '14', `rollout-2026-10-14T11-00-00-${SESSION}.jsonl`), '');
    writeFileSync(join(root, '2026', '10', '14', 'notes.txt'), '');
    expect(findCodexSessions(root).map(file => file.sessionId)).toEqual([SESSION]);
  });
});

const geminiChat = {
  sessionId: 'bcdb574f-1eb3-4cfd-a75b-6bd734a71639',
  messages: [
    { id: 'u1', timestamp: at(0), type: 'user', content: [{ text: 'Should the icon be a PNG or an SVG?' }] },
    { id: 'g1', timestamp: at(1), type: 'gemini', content: '', thoughts: [{ subject: 'thinking' }], toolCalls: [
      { id: 'run_1', name: 'run_shell_command', args: { command: 'ls assets' }, status: 'success', timestamp: at(2), result: [{ functionResponse: { id: 'run_1', name: 'run_shell_command', response: { output: 'icon.svg' } } }] },
      { id: 'run_2', name: 'read_file', args: { path: 'x' }, status: 'error', timestamp: at(3), result: [{ functionResponse: { response: { error: 'no such file' } } }] },
    ] },
    { id: 'g2', timestamp: at(4), type: 'gemini', content: 'Decision: ship an SVG with a PNG fallback.' },
  ],
};

describe('Gemini CLI chats', () => {
  it('reads the prompt, each tool call with its result, and the answer', () => {
    const session = parseGeminiChat(JSON.stringify(geminiChat), 'fallback', '/x/chats/session-1.json');
    expect(session.sessionId).toBe('bcdb574f-1eb3-4cfd-a75b-6bd734a71639');
    expect(session.events).toMatchObject([
      { kind: 'prompt', uuid: 'u1', text: 'Should the icon be a PNG or an SVG?' },
      { kind: 'tool', toolUseId: 'run_1', toolName: 'run_shell_command', toolInput: { command: 'ls assets' }, toolResponse: 'icon.svg', failed: false },
      { kind: 'tool', toolUseId: 'run_2', toolName: 'read_file', failed: true, error: 'no such file' },
      { kind: 'assistant', messageId: 'g2', text: 'Decision: ship an SVG with a PNG fallback.' },
    ]);
  });
  it('takes the working folder from the project marker beside the chats folder', () => {
    const root = tempRoot();
    mkdirSync(join(root, 'shop', 'chats'), { recursive: true });
    writeFileSync(join(root, 'shop', '.project_root'), '/work/shop\n');
    const file = join(root, 'shop', 'chats', 'session-2026-10-14T11-00-abc.json');
    writeFileSync(file, JSON.stringify(geminiChat));
    const [found] = findGeminiSessions(root);
    expect(found.transcriptPath).toBe(file);
    return GEMINI_SOURCE.read(found).then(session => expect(session.projectDir).toBe('/work/shop'));
  });
  it('leaves out a tool call that is still running or waiting for approval', () => {
    const chat = { sessionId: 's', messages: [{ id: 'g', timestamp: at(1), type: 'gemini', content: '', toolCalls: [{ id: 'c1', name: 'run_shell_command', args: {}, status: 'awaiting_approval' }, { id: 'c2', name: 'read_file', args: {}, status: 'success', result: [] }] }] };
    expect(parseGeminiChat(JSON.stringify(chat), 'f', '/x').events.map(event => event.kind === 'tool' && event.toolUseId)).toEqual(['c2']);
  });
  it('refuses a file that is not a chat', () => {
    expect(() => parseGeminiChat('{"hello":1}', 'f', '/x')).toThrow(/not a Gemini CLI chat/);
  });
});

function fakeWorker() {
  const sent = { prompts: [] as NormalizedHookInput[], toolUses: [] as NormalizedHookInput[], summaries: [] as NormalizedHookInput[] };
  const stored = new Map<string, RecordedSession>();
  const ledgers = new Map<string, ImportLedger>();
  let clock = Date.parse('2026-10-15T12:00:00Z');
  const recordFor = (id: string): RecordedSession => {
    let recorded = stored.get(id);
    if (!recorded) stored.set(id, recorded = { prompts: [], toolUseIds: new Set(), hasObservations: false });
    return recorded;
  };
  const deps: TranscriptImportDeps = {
    async sendPrompt(input) { sent.prompts.push(input); clock += 5; if (!isPromptSkippedByWorker(input.prompt ?? '')) recordFor(input.sessionId).prompts.push({ text: promptKey(input.prompt ?? ''), createdAtEpochMs: clock }); },
    async sendToolUse(input) { sent.toolUses.push(input); if (input.toolUseId) recordFor(input.sessionId).toolUseIds.add(input.toolUseId); },
    async sendSummary(input) { sent.summaries.push(input); },
    async readRecorded(id) { const r = recordFor(id); return { prompts: [...r.prompts], toolUseIds: new Set(r.toolUseIds), hasObservations: r.hasObservations }; },
    readLedger: id => ({ prompts: [...(ledgers.get(id)?.prompts ?? [])], summaries: [...(ledgers.get(id)?.summaries ?? [])] }),
    saveLedger: (id, ledger) => { ledgers.set(id, { prompts: [...ledger.prompts], summaries: [...ledger.summaries] }); },
    usesServerRuntime: () => false,
    pendingSpoolFor: () => 0,
    now: () => clock,
    async backlog() { return 0; },
    async ensureWorker() { return true; },
    async sleep(ms) { clock += ms; },
    log: () => {},
    projectOf: dir => dir,
    shouldTrack: () => true,
    isDropped: () => false,
  };
  return { deps, sent };
}

const options = (projectDir: string, extra: Partial<TranscriptImportOptions> = {}): TranscriptImportOptions => ({ sinceMs: null, untilMs: null, projectDir, dryRun: false, ...extra });

function codexFolder(root: string): string {
  const dir = join(root, 'sessions', '2026', '10', '14');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `rollout-2026-10-14T11-00-00-${SESSION}.jsonl`), jsonl(codexLines('/work/shop')));
  return join(root, 'sessions');
}

describe('importing chats through the same replay as Claude Code', () => {
  it('sends each prompt, tool use and summary under the agent\'s own name', async () => {
    const folder = codexFolder(tempRoot());
    const worker = fakeWorker();
    const result = await runTranscriptImport(options(folder), worker.deps, CODEX_SOURCE);
    expect(result).toMatchObject({ sessionsScanned: 1, sessionsWithWork: 1, prompts: 1, toolUses: 2, summaries: 1 });
    expect(worker.sent.prompts.map(input => input.prompt)).toEqual(['Which database should the importer use?']);
    expect(worker.sent.summaries.map(input => input.lastAssistantMessage)).toEqual(['Decision: we use SQLite, because the worker already ships it.']);
    for (const input of [...worker.sent.prompts, ...worker.sent.toolUses, ...worker.sent.summaries]) {
      expect(input.platform).toBe('codex');
      expect(input.sessionId).toBe(SESSION);
      expect(input.cwd).toBe('/work/shop');
    }
  });

  it('skips chats it already imported on a second run', async () => {
    const folder = codexFolder(tempRoot());
    const worker = fakeWorker();
    await runTranscriptImport(options(folder), worker.deps, CODEX_SOURCE);
    const before = [worker.sent.prompts.length, worker.sent.toolUses.length, worker.sent.summaries.length];
    const again = await runTranscriptImport(options(folder), worker.deps, CODEX_SOURCE);
    expect([worker.sent.prompts.length, worker.sent.toolUses.length, worker.sent.summaries.length]).toEqual(before);
    expect(again).toMatchObject({ prompts: 0, toolUses: 0, summaries: 0, sessionsWithWork: 0 });
    expect(again.alreadyRecorded).toBeGreaterThan(0);
  });

  it('a dry run sends nothing, and measures what the note writer would read', async () => {
    const folder = codexFolder(tempRoot());
    const worker = fakeWorker();
    const refuse = async () => { throw new Error('a dry run must not send'); };
    const result = await runTranscriptImport(options(folder, { dryRun: true }), { ...worker.deps, sendPrompt: refuse, sendToolUse: refuse, sendSummary: refuse }, CODEX_SOURCE);
    expect(result).toMatchObject({ prompts: 1, toolUses: 2, summaries: 1 });
    expect(result.toolChars).toBeGreaterThan(20);
    expect(result.summaryChars).toBe('Decision: we use SQLite, because the worker already ships it.'.length);
  });

  it('counts a chat that does not say which folder it was in, rather than guessing', async () => {
    const root = tempRoot();
    const dir = join(root, 'shop', 'chats');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'session-1.json'), JSON.stringify(geminiChat));
    const worker = fakeWorker();
    const result = await runTranscriptImport(options(root, { dryRun: true }), worker.deps, GEMINI_SOURCE);
    expect(result).toMatchObject({ sessionsScanned: 1, sessionsWithoutFolder: 1, prompts: 0 });
  });

  it('stops with a plain message when the folder is missing', async () => {
    const result = await runTranscriptImport(options('/nowhere/at/all'), fakeWorker().deps, CODEX_SOURCE);
    expect(result.error).toBe('no Codex CLI chats folder at /nowhere/at/all');
  });
});

describe('the cost estimate', () => {
  const result = { toolUses: 100, summaries: 10, toolChars: 400_000, summaryChars: 20_000, sessionsWithWork: 5 };
  it('adds up what the writer reads and writes, and prices it where the price is known', () => {
    const estimate = estimateWriterCost(result, 'claude-haiku-4-5-20251001');
    expect(estimate.calls).toBe(110);
    expect(estimate.inputTokens).toBe(105_000 + 110 * 300 + 5 * 3_100);
    expect(estimate.outputTokens).toBe(100 * 400 + 10 * 450);
    expect(estimate.usd).toBeCloseTo((estimate.inputTokens + estimate.outputTokens * 5) / 1_000_000, 6);
    expect(describeEstimate(estimate, 'Your note writer is claude.')).toMatch(/^Estimated note-writing cost: about \$0\.\d\d \(about \d+k tokens read and \d+k written\) at Claude Haiku 4\.5 rates, \$1 in and \$5 out per million tokens\. Your note writer is claude\.$/);
  });
  it('gives the work, not a price, for a model it does not know', () => {
    const estimate = estimateWriterCost(result, 'some-other-model');
    expect(estimate.usd).toBeNull();
    expect(describeEstimate(estimate, 'Your note writer is codex.')).toContain('Estimated note-writing work:');
  });
  it('says there is nothing to spend when nothing is new', () => {
    expect(describeEstimate(estimateWriterCost({ toolUses: 0, summaries: 0, toolChars: 0, summaryChars: 0, sessionsWithWork: 0 }, ''), 'x')).toBe('Nothing for the note writer to do, so nothing to spend.');
  });
});

describe('the command', () => {
  it('needs a known tool and sensible times', () => {
    expect(() => parseChatArgs([])).toThrow(/Say which tool/);
    expect(() => parseChatArgs(['--from', 'emacs'])).toThrow(/not a tool MemIndex can read chats from/);
    expect(() => parseChatArgs(['--from', 'codex', '--since', 'soon'])).toThrow(/--since needs a date/);
    expect(() => parseChatArgs(['--from', 'codex', '--since', '2026-10-02', '--until', '2026-10-01'])).toThrow(/after --until/);
    const parsed = parseChatArgs(['--from', 'Codex-CLI', '--dir', '/chats', '--dry-run']);
    expect(parsed.source).toBe(CODEX_SOURCE);
    expect(parsed.options).toEqual({ sinceMs: null, untilMs: null, projectDir: '/chats', dryRun: true });
    expect(parseChatArgs(['--from', 'gemini']).options.projectDir).toBe(GEMINI_SOURCE.defaultDir());
  });
  it('knows its tools by name', () => {
    expect(CHAT_SOURCES.map(source => source.id)).toEqual(['codex', 'gemini', 'claude-code']);
    expect(chatSourceFor('gemini-cli')).toBe(GEMINI_SOURCE);
    expect(chatSourceFor('nope')).toBeUndefined();
  });
  it('reports a preview in plain words', () => {
    const result = { sessionsScanned: 12, sessionsWithWork: 9, sessionsExcluded: 1, sessionsWithoutFolder: 2, prompts: 41, toolUses: 188, summaries: 9, alreadyRecorded: 3, outOfOrder: 0, toolChars: 600_000, summaryChars: 30_000 };
    const lines = formatChatReport(result, CODEX_SOURCE, true, { model: 'claude-haiku-4-5-20251001', description: 'Your note writer is claude (claude-haiku-4-5-20251001).' });
    expect(lines[0]).toBe('Read 12 Codex CLI chats: 9 with something new to import, 1 in folders you excluded, 2 skipped because the chat does not say which folder it was in.');
    expect(lines[1]).toBe('Would send 41 prompts, 188 tool uses and 9 summaries to the note writer (3 events were already in MemIndex and are skipped).');
    expect(lines[2]).toStartWith('Estimated note-writing cost: about $');
    expect(lines.at(-1)).toBe('Dry run. Nothing was sent.');
  });
});
