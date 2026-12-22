import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { recordObserverFailure, recordObserverSuccess } from '../../src/shared/observer-health.js';
import {
  judgeGrokBot,
  judgeNoteWriter,
  judgeQuotaFallback,
  judgeWorkerDependencies,
  noteWriterWarning,
  nothingRecordsChats,
  type NoteWriterFacts,
  type WorkerDependencyFacts,
} from '../../src/npx-cli/commands/doctor-note-writer.js';

const ready: NoteWriterFacts = {
  configured: 'claude',
  quotaFallback: 'claude',
  claude: { hasCredentials: true },
  gemini: { hasKey: false },
  openrouter: { hasKey: false },
  openaiCompatible: { label: 'Custom', hasUrl: false, hasModel: false, needsKey: true, hasKey: false },
  codex: { found: true, path: 'codex', hasChatGptLogin: true },
  lastFailure: null,
};
const facts = (changes: Partial<NoteWriterFacts>): NoteWriterFacts => ({ ...ready, ...changes });

describe('doctor: note writer', () => {
  it('is fine when Claude has a login', () => {
    expect(judgeNoteWriter(ready)).toMatchObject({ status: 'ok', detail: 'claude', required: false });
  });

  it('fails plainly when there is no Claude login or key', () => {
    const check = judgeNoteWriter(facts({ claude: { hasCredentials: false } }));
    expect(check.status).toBe('fail');
    expect(check.required).toBe(true);
    expect(check.detail).toContain('cannot write notes');
    expect(check.detail).toContain('/login');
    expect(check.detail).toContain('ANTHROPIC_API_KEY');
    expect(check.detail).toContain('CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('names an expired login and the way out', () => {
    const check = judgeNoteWriter(facts({ claude: { hasCredentials: true, staleLoginReason: 'The Claude Code login in the credential store has expired' } }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('has expired');
    expect(check.detail).toContain('/login');
    expect(check.detail).toContain('CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('says when the Claude command cannot be launched', () => {
    const check = judgeNoteWriter(facts({ claude: { hasCredentials: true, cliProblem: 'the Claude Code command was not found or cannot be launched' } }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('cannot be launched');
  });

  it('says a selected provider with no key falls back to Claude, and is fine when Claude works', () => {
    const check = judgeNoteWriter(facts({ configured: 'openrouter' }));
    expect(check.status).toBe('ok');
    expect(check.detail).toContain('OpenRouter is selected but has no API key');
    expect(check.detail).toContain('uses Claude instead');
  });

  it('fails when the selected provider has no key and Claude cannot stand in either', () => {
    const check = judgeNoteWriter(facts({ configured: 'gemini', claude: { hasCredentials: false } }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('Gemini is selected but has no API key');
    expect(check.detail).toContain('cannot work either');
  });

  it('accepts a keyed provider on its own', () => {
    expect(judgeNoteWriter(facts({ configured: 'openrouter', openrouter: { hasKey: true }, claude: { hasCredentials: false } })))
      .toMatchObject({ status: 'ok', detail: 'openrouter' });
  });

  it('explains what an OpenAI-compatible writer is missing', () => {
    const gateway = { label: 'NVIDIA NIM', hasUrl: true, hasModel: true, needsKey: true, hasKey: false };
    expect(judgeNoteWriter(facts({ configured: 'openai-compatible', openaiCompatible: gateway, claude: { hasCredentials: false } })).detail)
      .toContain('has no API key');
    expect(judgeNoteWriter(facts({ configured: 'openai-compatible', openaiCompatible: { ...gateway, hasModel: false } })).detail)
      .toContain('has no model');
    expect(judgeNoteWriter(facts({ configured: 'openai-compatible', openaiCompatible: { ...gateway, hasUrl: false } })).detail)
      .toContain('has no base URL');
    expect(judgeNoteWriter(facts({ configured: 'openai-compatible', openaiCompatible: { ...gateway, needsKey: false } })).status).toBe('ok');
  });

  it('fails when the Codex CLI is not installed, with no Claude fallback', () => {
    const check = judgeNoteWriter(facts({ configured: 'codex', codex: { found: false, path: 'codex', hasChatGptLogin: false } }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('Codex CLI was not found');
  });

  it('rejects a provider name that does not exist', () => {
    const check = judgeNoteWriter(facts({ configured: 'gpt' }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('not a note writer');
  });

  it('ignores a failure that belongs to a provider that is no longer in use', () => {
    const check = judgeNoteWriter(facts({
      configured: 'openrouter',
      openrouter: { hasKey: true },
      lastFailure: { lastErrorMessage: 'Claude was signed out', lastErrorAction: null, lastErrorProvider: 'claude', consecutiveFailures: 5 },
    }));
    expect(check.status).toBe('ok');
  });

  it('reports a writer that is set up but keeps failing, with the reason', () => {
    const check = judgeNoteWriter(facts({
      lastFailure: {
        lastErrorMessage: 'The model refused the request: no',
        lastErrorAction: 'Pick another model',
        lastErrorProvider: 'claude',
        consecutiveFailures: 4,
      },
    }));
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('4 times in a row');
    expect(check.detail).toContain('The model refused the request: no');
    expect(check.detail).toContain('Pick another model');
  });
});

describe('doctor: worker dependencies', () => {
  const healthy: WorkerDependencyFacts = {
    bunVersion: '1.3.2',
    uvVersion: null,
    needsUv: false,
    treeSitterUsable: true,
    dataDir: '/home/me/.memindex',
    dataDirWritable: true,
    workerReachable: true,
    reportedByWorker: [],
  };

  it('lists what the worker needs when all is well', () => {
    const check = judgeWorkerDependencies(healthy);
    expect(check.status).toBe('ok');
    expect(check.detail).toContain('Bun v1.3.2');
    expect(check.detail).toContain('tree-sitter CLI');
    expect(check.detail).toContain('/home/me/.memindex is writable');
    expect(check.detail).toContain('the worker reports nothing wrong');
  });

  it('flags a missing Bun, an unwritable data folder and uv when search needs it', () => {
    const check = judgeWorkerDependencies({ ...healthy, bunVersion: null, needsUv: true, dataDirWritable: false });
    expect(check.status).toBe('warn');
    expect(check.detail).toContain('PROBLEM: Bun is missing');
    expect(check.detail).toContain('PROBLEM: uv is missing');
    expect(check.detail).toContain('not writable');
  });

  it('passes on what the running worker says is wrong', () => {
    const check = judgeWorkerDependencies({
      ...healthy,
      reportedByWorker: [{ dependency: 'claude_cli', kind: 'setup_required', message: 'Claude Code CLI cannot be launched', remediation: 'Run `claude update`', recordedAtMs: 1 }],
    });
    expect(check.status).toBe('warn');
    expect(check.detail).toContain('claude_cli: Claude Code CLI cannot be launched — Run `claude update`');
  });

  it('says so when the worker is not running', () => {
    expect(judgeWorkerDependencies({ ...healthy, workerReachable: false, reportedByWorker: null }).detail).toContain('worker is not running');
  });

  it('does not call a responding worker stopped when its report is unavailable', () => {
    const row = judgeWorkerDependencies({ ...healthy, reportedByWorker: null });
    expect(row.detail).not.toContain('worker is not running');
    expect(row.detail).toContain('worker responded');
  });
});

describe('doctor: Codex subscription readiness', () => {
  it('requires the existing ChatGPT sign-in for a primary Codex writer', () => {
    const check = judgeNoteWriter(facts({ configured: 'codex', codex: { found: true, path: 'codex', hasChatGptLogin: false } }));
    expect(check).toMatchObject({ status: 'fail', required: true });
    expect(check.detail).toContain('codex login');
    expect(check.detail).toContain('same user');
    expect(check.detail).toContain('API key alone');
  });

  it('accepts a primary Codex writer with a usable ChatGPT login', () => {
    expect(judgeNoteWriter(facts({ configured: 'codex' }))).toMatchObject({ status: 'ok', detail: 'codex' });
  });

  it('warns about a missing fallback login without failing the primary writer', () => {
    const configured = facts({ quotaFallback: 'codex', codex: { found: true, path: 'codex', hasChatGptLogin: false } });
    expect(judgeNoteWriter(configured).status).toBe('ok');
    expect(judgeQuotaFallback(configured)).toMatchObject({ status: 'warn', required: false });
    expect(judgeQuotaFallback(configured)?.detail).toContain('codex login');
  });

  it('reports a missing fallback executable', () => {
    const check = judgeQuotaFallback(facts({ quotaFallback: 'codex', codex: { found: false, path: '/missing/codex', hasChatGptLogin: true } }));
    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain('/missing/codex');
  });

  it('reports readiness for a signed-in fallback and skips an unused fallback', () => {
    expect(judgeQuotaFallback(facts({ quotaFallback: 'codex' }))).toMatchObject({ name: 'Quota fallback', status: 'ok' });
    expect(judgeQuotaFallback(ready)).toBeNull();
    expect(judgeQuotaFallback(facts({ configured: 'codex', quotaFallback: 'codex' }))).toBeNull();
  });
});

describe('the note writer warning setup and status print', () => {
  it('says nothing when notes can be written', () => {
    expect(noteWriterWarning(ready)).toBeNull();
  });

  it('says chats are recorded, that no notes are written, why, and how to check', () => {
    const warning = noteWriterWarning(facts({ claude: { hasCredentials: false } }));
    expect(warning).toStartWith('Chats are recorded, but no notes are being written from them: no Claude login or API key was found');
    expect(warning).toContain('/login');
    expect(warning).toEndWith('Then check it with: npx memindex doctor');
    expect(warning).not.toContain('cannot write notes:');
  });

  it('names both problems when Claude is neither signed in nor installed', () => {
    const warning = noteWriterWarning(facts({ claude: { hasCredentials: false, cliProblem: 'the Claude Code command was not found' } }));
    expect(warning).toContain('no Claude login');
    expect(warning).toContain('Also, the Claude Code command was not found');
  });

  it('reports a writer that is set up but keeps failing', () => {
    const lastFailure = { lastErrorMessage: 'Not logged in', lastErrorAction: null, lastErrorProvider: 'claude', consecutiveFailures: 4 };
    expect(noteWriterWarning(facts({ lastFailure }))).toContain('failed 4 times in a row');
  });
});

describe('checkNoteWriter reads this computer', () => {
  const keys = ['HOME', 'USERPROFILE', 'PATH', 'MEMINDEX_ENV_FILE', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
  let home: string;

  /** A fresh process, because the home folder is read once at start. */
  function check(settings: Record<string, string>, workerEnv?: string, options = '{}'): string | null {
    mkdirSync(join(home, '.memindex'), { recursive: true });
    writeFileSync(join(home, '.memindex', 'settings.json'), JSON.stringify(settings));
    if (workerEnv !== undefined) writeFileSync(join(home, '.memindex', 'worker.env'), workerEnv);
    const env: Record<string, string | undefined> = { ...process.env };
    for (const key of keys) delete env[key];
    const script = `import { checkNoteWriter } from ${JSON.stringify(join(import.meta.dir, '../../src/npx-cli/commands/doctor-note-writer.ts'))};
      process.stdout.write('RESULT' + JSON.stringify(await checkNoteWriter(${options})));`;
    const run = spawnSync(process.execPath, ['-e', script], {
      env: { ...env, HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', MEMINDEX_DATA_DIR: join(home, '.memindex'), MEMINDEX_ENV_FILE: join(home, '.memindex', '.env') },
      encoding: 'utf-8',
      timeout: 30_000,
    });
    const at = run.stdout.lastIndexOf('RESULT');
    if (at < 0) throw new Error(run.stderr || run.stdout);
    return JSON.parse(run.stdout.slice(at + 6));
  }

  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'memindex-note-writer-')); });
  afterEach(() => { removeTree(home, dirname(home)); });

  it('warns when nothing is signed in', () => {
    expect(check({ MEMINDEX_PROVIDER: 'claude' })).toContain('no Claude login or API key was found');
  }, 40_000);

  it('stays quiet when note writing is paused on purpose or a server writes the notes', () => {
    expect(check({ MEMINDEX_PROVIDER: 'claude', MEMINDEX_OBSERVER_ENABLED: 'false' })).toBeNull();
    expect(check({ MEMINDEX_PROVIDER: 'claude', MEMINDEX_RUNTIME: 'server' })).toBeNull();
  }, 70_000);

  it('counts a sign-in that only the worker is given', () => {
    const settings = { MEMINDEX_PROVIDER: 'claude' };
    const signedIn = 'export CLAUDE_CODE_OAUTH_TOKEN="fixture-value"\n';
    expect(check(settings, signedIn)).toContain('no Claude login');
    writeFileSync(join(home, '.memindex', 'start-worker.sh'), '#!/bin/sh\n');
    expect(check(settings, signedIn) ?? '').not.toContain('no Claude login');
    for (const empty of ['CLAUDE_CODE_OAUTH_TOKEN=\n', 'CLAUDE_CODE_OAUTH_TOKEN=\n# note\n', 'CLAUDE_CODE_OAUTH_TOKEN=\nOTHER=value\n', 'CLAUDE_CODE_OAUTH_TOKEN=""\n']) {
      expect(check(settings, empty)).toContain('no Claude login');
    }
  }, 70_000);

  it.skipIf(process.platform === 'win32')('gives up on a Claude command that hangs and ignores being stopped', () => {
    const stuck = join(home, 'claude');
    writeFileSync(stuck, `#!/bin/sh\ntrap '' TERM\necho $$ >> '${join(home, 'pids')}'\nsleep 20 &\nwhile :; do sleep 1; done\n`);
    chmodSync(stuck, 0o755);
    const startedAt = Date.now();
    expect(check({ MEMINDEX_PROVIDER: 'claude', CLAUDE_CODE_PATH: stuck }, undefined, '{ limitMs: 3_000 }')).toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(12_000);
    const pids = readFileSync(join(home, 'pids'), 'utf-8').trim().split('\n').map(Number);
    const running = pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    for (const pid of running) process.kill(pid, 'SIGKILL');
    expect(running).toEqual([]);
  }, 40_000);

  it('stops warning after the first note that succeeds', () => {
    const settings = { MEMINDEX_PROVIDER: 'gemini', MEMINDEX_GEMINI_API_KEY: 'fixture-value' };
    const health = join(home, '.memindex', 'observer-health.json');
    recordObserverFailure('gemini', { message: 'Not logged in', kind: 'auth_invalid' }, health);
    expect(check(settings)).toContain('failed once');
    recordObserverSuccess(health);
    expect(check(settings)).toBeNull();
  }, 70_000);

  it('leaves out past failures during setup only', () => {
    const settings = { MEMINDEX_PROVIDER: 'gemini', MEMINDEX_GEMINI_API_KEY: 'fixture-value' };
    mkdirSync(join(home, '.memindex'), { recursive: true });
    writeFileSync(join(home, '.memindex', 'observer-health.json'), JSON.stringify({
      consecutiveFailures: 5, failingSinceAt: 1, lastErrorAt: Date.now(), lastErrorMessage: 'bad key', lastErrorProvider: 'gemini', lastSuccessAt: null,
    }));
    expect(check(settings)).toContain('bad key');
    expect(check(settings, undefined, '{ configurationOnly: true }')).toBeNull();
  }, 70_000);
});

describe('doctor: Grok Bot that keeps its chats where MemIndex cannot read them', () => {
  it('does not call a missing AI sign-in an error when no tool records chats', () => {
    const check = judgeNoteWriter(facts({ claude: { hasCredentials: false }, nothingRecorded: true }));
    expect(check.status).toBe('ok');
    expect(check.required).toBe(false);
    expect(check.detail).toContain('save_memory');
    expect(noteWriterWarning(facts({ claude: { hasCredentials: false }, nothingRecorded: true }))).toBeNull();
  });

  it('still warns when other tools record and no AI sign-in exists', () => {
    expect(judgeNoteWriter(facts({ claude: { hasCredentials: false }, nothingRecorded: false })).status).toBe('fail');
    expect(noteWriterWarning(facts({ claude: { hasCredentials: false } }))).toContain('Chats are recorded, but no notes are being written');
  });

  it('says plainly that the chats cannot be recorded and what the bot can do instead', () => {
    const check = judgeGrokBot({ watchable: 0, unrecordable: 1 });
    expect(check?.status).toBe('warn');
    expect(check?.required).toBe(false);
    expect(check?.detail).toContain('cannot be recorded on this machine');
    expect(check?.detail).toContain('save_memory');
    expect(judgeGrokBot({ watchable: 2, unrecordable: 0 })).toBeNull();
    expect(judgeGrokBot({ watchable: 1, unrecordable: 1 })?.detail).toContain('1 Grok Bot agent(s)');
  });

  it('counts as nothing recorded only when Grok Bot is all there is', () => {
    const alone = { grokBot: { watchable: 0, unrecordable: 1 }, otherToolsSetUp: 0, otherToolsInstalled: 0, otherWatches: 0 };
    expect(nothingRecordsChats(alone)).toBe(true);
    expect(nothingRecordsChats({ ...alone, otherToolsSetUp: 1 })).toBe(false);
    expect(nothingRecordsChats({ ...alone, otherToolsInstalled: 1 })).toBe(false);
    expect(nothingRecordsChats({ ...alone, otherWatches: 1 })).toBe(false);
    expect(nothingRecordsChats({ ...alone, grokBot: { watchable: 1, unrecordable: 1 } })).toBe(false);
    expect(nothingRecordsChats({ ...alone, grokBot: { watchable: 0, unrecordable: 0 } })).toBe(false);
  });
});
