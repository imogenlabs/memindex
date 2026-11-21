import { describe, expect, it } from 'bun:test';
import {
  judgeNoteWriter,
  judgeQuotaFallback,
  judgeWorkerDependencies,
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
