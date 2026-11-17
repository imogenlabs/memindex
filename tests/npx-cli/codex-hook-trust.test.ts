import { describe, expect, it } from 'bun:test';
import {
  codexHookTrustCheck,
  offerCodexHookTrust,
} from '../../src/npx-cli/commands/codex.js';
import type { CodexHookTrustResult } from '../../src/services/integrations/CodexHookTrust.js';

const needsTrust: CodexHookTrustResult = { status: 'checked', hooks: [
  { key: 'memindex@memindex-local:session-start', currentHash: 'start', trustStatus: 'untrusted' },
  { key: 'memindex@memindex-local:stop', currentHash: 'stop', trustStatus: 'modified' },
  { key: 'memindex@memindex-local:prompt', currentHash: 'prompt', trustStatus: 'trusted' },
] };
const trusted: CodexHookTrustResult = { status: 'checked', hooks: needsTrust.hooks.map(hook => ({ ...hook, trustStatus: 'trusted' })) };

function dependencies(result: CodexHookTrustResult = needsTrust, accepted = true) {
  const messages: string[] = [];
  const questions: string[] = [];
  let writes = 0;
  return {
    messages, questions,
    writes: () => writes,
    deps: {
      check: async () => result,
      trust: async () => { writes++; return trusted; },
      confirm: async (message: string) => { questions.push(message); return accepted; },
      report: (message: string) => { messages.push(message); },
    },
  };
}

describe('Codex hook trust consent', () => {
  it('asks before trusting the hooks and reports success after confirmation', async () => {
    const test = dependencies();
    await offerCodexHookTrust({ interactive: true, yes: false }, test.deps);
    expect(test.questions).toHaveLength(1);
    expect(test.questions[0]).toContain('2');
    expect(test.questions[0]).toContain('Codex');
    expect(test.writes()).toBe(1);
    expect(test.messages.join('\n')).toContain('Codex hooks: trusted OK');
  });

  it('does not write when the user says no and explains the consequence and fix', async () => {
    const test = dependencies(needsTrust, false);
    await offerCodexHookTrust({ interactive: true, yes: false }, test.deps);
    expect(test.writes()).toBe(0);
    expect(test.messages.join('\n').toLowerCase()).toContain('memory');
    expect(test.messages.join('\n')).toContain('npx memindex codex trust-hooks');
  });

  it('does not prompt or write non-interactively without --yes', async () => {
    const test = dependencies();
    await offerCodexHookTrust({ interactive: false, yes: false }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(0);
    expect(test.messages.join('\n')).toContain('npx memindex codex trust-hooks');
  });

  it.each([true, false])('--yes trusts without asking when interactive is %s', async interactive => {
    const test = dependencies();
    await offerCodexHookTrust({ interactive, yes: true }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(1);
    expect(test.messages.join('\n')).toContain('Codex hooks: trusted OK');
  });

  it('does not ask or write when all hooks are already trusted', async () => {
    const test = dependencies(trusted);
    await offerCodexHookTrust({ interactive: true, yes: false }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(0);
    expect(test.messages.join('\n')).toContain('trusted OK');
  });

  it.each([
    { hooks: [] },
    { hooks: [{ key: 'memindex@memindex-local:stop', currentHash: 'stop', trustStatus: 'disabled' }] },
  ])('does not claim trust for missing or unsupported hook states', async ({ hooks }) => {
    const test = dependencies({ status: 'checked', hooks });
    await offerCodexHookTrust({ interactive: true, yes: true }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(0);
    expect(test.messages.join('\n')).not.toContain('trusted OK');
  });

  it.each(['missing', 'unavailable'] as const)('does not claim trust when the check is %s', async status => {
    const test = dependencies({ status, reason: 'App-server is unavailable' });
    await offerCodexHookTrust({ interactive: true, yes: true }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(0);
    expect(test.messages.join('\n')).not.toContain('trusted OK');
    expect(test.messages.join('\n')).toContain('App-server is unavailable');
  });

  it('reports a failed trust write without claiming success', async () => {
    const test = dependencies();
    await offerCodexHookTrust({ interactive: false, yes: true }, {
      ...test.deps,
      trust: async () => ({ status: 'unavailable', reason: 'Config is read-only' }),
    });
    expect(test.messages.join('\n')).toContain('Config is read-only');
    expect(test.messages.join('\n')).not.toContain('trusted OK');
  });

  it.each([
    { status: 'missing', reason: 'Codex is not installed' },
    { status: 'checked', hooks: [] },
  ] as CodexHookTrustResult[])('silently skips absent hooks on an update fallback', async result => {
    const test = dependencies(result);
    await offerCodexHookTrust({ interactive: true, yes: true, onlyIfPresent: true }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(0);
    expect(test.messages).toEqual([]);
  });

  it('still offers trust for existing hooks on an update fallback', async () => {
    const test = dependencies();
    await offerCodexHookTrust({ interactive: true, yes: false, onlyIfPresent: true }, test.deps);
    expect(test.questions).toHaveLength(1);
    expect(test.writes()).toBe(1);
    expect(test.messages.join('\n')).toContain('Codex hooks: trusted OK');
  });

  it('still reports an unavailable check on an update fallback', async () => {
    const test = dependencies({ status: 'unavailable', reason: 'Method not found' });
    await offerCodexHookTrust({ interactive: false, yes: true, onlyIfPresent: true }, test.deps);
    expect(test.questions).toEqual([]);
    expect(test.writes()).toBe(0);
    expect(test.messages.join('\n')).toContain('Method not found');
  });
});

describe('doctor Codex hook trust states', () => {
  it('is OK only when all discovered MemIndex hooks are trusted', () => {
    expect(codexHookTrustCheck(trusted)).toMatchObject({ name: 'Codex hooks', status: 'ok', required: false });
  });

  it('warns with the number needing trust and the repair command', () => {
    const check = codexHookTrustCheck(needsTrust);
    expect(check).toMatchObject({ name: 'Codex hooks', status: 'warn', required: false });
    expect(check.detail).toContain('2');
    expect(check.detail).toContain('npx memindex codex trust-hooks');
  });

  it('skips when Codex is not installed', () => {
    const check = codexHookTrustCheck({ status: 'missing', reason: 'Codex is not installed' });
    expect(check).toMatchObject({ name: 'Codex hooks', status: 'ok', required: false });
    expect(check.detail.toLowerCase()).toContain('skipped');
  });

  it('reports unavailable app-server as could not be checked without failing doctor', () => {
    const check = codexHookTrustCheck({ status: 'unavailable', reason: 'Method not found' });
    expect(check).toMatchObject({ name: 'Codex hooks', status: 'warn', required: false });
    expect(check.detail).toContain('could not be checked');
    expect(check.detail).toContain('Method not found');
  });

  it('does not call missing hooks trusted', () => {
    expect(codexHookTrustCheck({ status: 'checked', hooks: [] })).toMatchObject({ status: 'warn', required: false });
  });

  it('does not call unknown hook trust states trusted', () => {
    expect(codexHookTrustCheck({ status: 'checked', hooks: [
      { key: 'memindex@memindex-local:stop', currentHash: 'stop', trustStatus: 'disabled' },
    ] })).toMatchObject({ status: 'warn', required: false });
  });
});
