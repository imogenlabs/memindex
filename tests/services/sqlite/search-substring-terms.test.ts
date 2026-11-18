import { describe, expect, test } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';

const buildSubstringClause = (SessionSearch as unknown as {
  buildSubstringClause(query: string, columns: string[]): { clause: string; params: string[] };
}).buildSubstringClause;
const patterns = (query: string) => buildSubstringClause(query, ['o.title']).params;

describe('substring term selection', () => {
  test('retains the leading distinct terms while ignoring duplicates', () => {
    expect(patterns('first first second first third fourth')).toEqual(['%first%', '%second%', '%third%', '%fourth%']);
  });

  test('keeps mixed-script runs intact at the term boundary', () => {
    expect(patterns('alpha数据库beta𠮷野gamma 数据库')).toEqual(['%alpha%', '%数据库%', '%beta%', '%𠮷野%', '%gamma%']);
  });

  test('stops after the default number of distinct terms', () => {
    const terms = Array.from({ length: SessionSearch.MAX_SUBSTRING_TERMS + 20 }, (_, index) => `term${index}`);
    expect(patterns(terms.join(' '))).toEqual(terms.slice(0, SessionSearch.MAX_SUBSTRING_TERMS).map(term => `%${term}%`));
  });

  test('starts a fresh scan after an earlier scan stops at its cap', () => {
    patterns(Array.from({ length: SessionSearch.MAX_SUBSTRING_TERMS + 1 }, (_, index) => `term${index}`).join(' '));
    expect(patterns('four five six')).toEqual(['%four%', '%five%', '%six%']);
  });

  test('preserves the empty-query fallback', () => {
    expect(patterns('')).toEqual(['%%']);
  });
});
