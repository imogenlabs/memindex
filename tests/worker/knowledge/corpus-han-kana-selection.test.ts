import { beforeAll, describe, expect, it } from 'bun:test';
import { runCases, type SelectionOutcome } from './corpus-selection-fixture.js';

const cases = [
  { name: 'a two-Han-character query inside a Chinese title', question: '登录', title: '修复第三方登录超时' },
  { name: 'a two-Han-character query inside a Japanese title', question: '設定', title: '新しい設定を保存した' },
  { name: 'a hiragana query inside a Japanese title', question: 'あと', title: 'このあと確認した' },
  { name: 'a two-katakana query inside a Japanese title', question: 'メモ', title: '共有メモを保存した' },
  { name: 'a prolonged sound mark inside a Japanese term', question: 'サーバー', title: 'Older source', extra: { facts: ['ローカルサーバーを再起動した'] } },
  { name: 'a mixed Han and kana substring', question: '設定を', title: '新しい設定を保存した' },
  { name: 'a canonically equivalent kana substring', question: 'か\u3099め', title: '更新後のがめんを確認した' },
  { name: 'a Han substring containing a supplementary character', question: '𠮷野', title: '地域の𠮷野店を調べた' },
];

describe('Unspaced Han and kana evidence selection', () => {
  let outcomes: SelectionOutcome[];
  beforeAll(() => { outcomes = runCases(cases); });
  for (const [index, testCase] of cases.entries()) {
    it(`retains the matching observation for ${testCase.name}`, () => {
      const outcome = outcomes[index];
      expect(outcome.prompt).toContain(testCase.title);
      expect(outcome.prompt).not.toContain('Unrelated recent note');
      expect(outcome.prompt).toContain(testCase.question);
      expect(outcome.observationsUnchanged).toBe(true);
    });
  }
});

describe('Han and kana matching boundaries', () => {
  it('scores an exact Han word above an otherwise equal, newer substring match', () => {
    const [outcome] = runCases([{ question: '設定', observations: [
      { id: 41, title: '設定' }, { id: 42, title: '新しい設定を保存した' }, { id: 43, title: 'Unrelated recent note' },
    ] }]);
    expect(outcome.prompt).toContain('設定');
    expect(outcome.prompt).toContain('新しい設定を保存した');
    expect(outcome.prompt.indexOf('] 設定')).toBeLessThan(outcome.prompt.indexOf('新しい設定を保存した'));
    expect(outcome.prompt).not.toContain('Unrelated recent note');
  });

  it('does not add ASCII infix or single-character Han substring matches', () => {
    const [outcome] = runCases([{ question: 'auth token 設 𠮷', observations: [
      { id: 41, title: 'Authentication' }, { id: 42, title: 'Retokenize' },
      { id: 43, title: '再設定した' }, { id: 44, title: '地域の𠮷野店を調べた' },
    ] }]);
    expect(outcome.prompt).toContain('Authentication');
    expect(outcome.prompt).not.toContain('Retokenize');
    expect(outcome.prompt).not.toContain('再設定した');
    expect(outcome.prompt).not.toContain('地域の𠮷野店を調べた');
  });
});
