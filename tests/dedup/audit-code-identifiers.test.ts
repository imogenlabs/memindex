import { expect, test } from 'bun:test';
import { classifyPair } from '../../src/services/dedup/nearDuplicate.js';
import { computeTitleNormKey } from '../../src/services/sqlite/dedup-store.js';

const thresholds = { cosineThreshold: 0.78, vetoThetaIdf: 1 };

for (const [left, right] of [
  ['Fix foo_bar', 'Fix foo bar'],
  ['Fix foo.bar', 'Fix foo-bar'],
  ['Fix src/parser.ts', 'Fix src parser ts'],
  ['Fix rdlp-api', 'Fix rdlp api'],
  ['Fix _private', 'Fix private'],
  ['Fix $state', 'Fix state'],
  ['Fix C++', 'Fix C'],
  ['Fix C#', 'Fix C'],
  ['Use foo_bar instead of foo bar', 'Use foo bar instead of foo_bar'],
] as const) {
  test(`exact dedup preserves the identifier in ${left}`, () => {
    expect(classifyPair(left, right, () => 2, thresholds).tier).not.toBe('exact');
    expect(computeTitleNormKey('project', 'claude', left))
      .not.toBe(computeTitleNormKey('project', 'claude', right));
  });
}

test('identifier identity still tolerates case, Unicode composition, and surrounding punctuation', () => {
  const left = 'Fixed `Café_API`!';
  const right = 'fixed Cafe\u0301_api.';
  expect(classifyPair(left, right, () => 2, thresholds).tier).toBe('exact');
  expect(computeTitleNormKey('project', 'claude', left))
    .toBe(computeTitleNormKey('project', 'claude', right));
});
