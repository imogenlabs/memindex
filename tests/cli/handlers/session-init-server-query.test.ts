import { describe, expect, it } from 'bun:test';
import { buildServerSemanticQuery } from '../../../src/cli/handlers/session-init.js';

describe('buildServerSemanticQuery', () => {
  it('joins the distinct longer words with "or" so Postgres does not AND the whole prompt', () => {
    expect(buildServerSemanticQuery('Fix the Redis queue, then fix the queue lane')).toBe('redis or queue or then or lane');
  });

  it('caps the number of terms', () => {
    const prompt = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
    expect(buildServerSemanticQuery(prompt)!.split(' or ')).toHaveLength(12);
  });

  it('returns null when no word is long enough', () => {
    expect(buildServerSemanticQuery('a b to it')).toBeNull();
  });

  it('leaves <private> text out of the query', () => {
    expect(buildServerSemanticQuery('<private>supersecretpassword</private> Please check Redis')).toBe('please or check or redis');
  });
});
