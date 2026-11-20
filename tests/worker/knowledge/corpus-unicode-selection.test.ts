import { beforeAll, describe, expect, it } from 'bun:test';
import { runCases, type SelectionOutcome } from './corpus-selection-fixture.js';

const cases = [
  { name: 'decomposed question against a composed title', question: 're\u0301sume\u0301', title: 'Résumé' },
  { name: 'composed question against a decomposed title', question: 'résumé', title: 'Re\u0301sume\u0301' },
  { name: 'Hindi vowel marks in stored facts', question: 'किताब', title: 'Older source', extra: { facts: ['किताब'] } },
  { name: 'Bengali vowel marks in concepts', question: 'কিতাব', title: 'Older source', extra: { concepts: ['কিতাব'] } },
  { name: 'Hebrew points in narrative', question: 'כָּתַב', title: 'Older source', extra: { narrative: 'כָּתַב' } },
  { name: 'canonical file-path words', question: 'résumé', title: 'Older source', extra: { files_read: ['docs/re\u0301sume\u0301.md'] } },
  { name: 'canonical project words', question: 'Café', title: 'Older source', extra: { project: 'Cafe\u0301' } },
  { name: 'canonically reordered combining marks', question: 'a\u0327\u0301b', title: 'a\u0301\u0327b' },
  { name: 'canonical Unicode prefixes', question: 're\u0301su', title: 'résumé' },
  { name: 'existing decomposed Hangul syllables', question: '가', title: '가' },
  { name: 'equivalent composed Hangul syllables', question: '가', title: '가' },
  { name: 'existing decomposed Hangul prefixes', question: '가나', title: '가나다' },
  { name: 'equivalent composed Hangul prefixes', question: '가나', title: '가나다' },
  { name: 'existing ASCII prefixes', question: 'AUTH', title: 'Authentication' },
  { name: 'existing identifier and number tokens', question: 'API_v2', title: 'API_v2 update' },
];

describe('Unicode evidence selection', () => {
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

describe('Unicode matching boundaries', () => {
  it('retains the whole corpus when no observation matches the question', () => {
    const [outcome] = runCases([{ question: 'unmatched subject', observations: [
      { id: 41, title: 'Authentication' }, { id: 42, title: 'Cache retention' },
    ] }]);
    expect(outcome.prompt).toContain('Authentication');
    expect(outcome.prompt).toContain('Cache retention');
    expect(outcome.observationsUnchanged).toBe(true);
  });

  it('keeps differently accented words distinct', () => {
    const [outcome] = runCases([{ question: 'resume', observations: [
      { id: 41, title: 'résumé' }, { id: 42, title: 'resume' },
    ] }]);
    expect(outcome.prompt).toContain('resume');
    expect(outcome.prompt).not.toContain('résumé');
  });

  it('does not turn different vowel marks into the same word', () => {
    const [outcome] = runCases([{ question: 'किताब', observations: [
      { id: 41, title: 'किताब' }, { id: 42, title: 'कातिब' },
    ] }]);
    expect(outcome.prompt).toContain('किताब');
    expect(outcome.prompt).not.toContain('कातिब');
  });
});

