import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { computeToolUseContentHash } from '../../src/services/sqlite/tool-uses.js';
import { computeObservationContentHash } from '../../src/services/sqlite/observations/store.js';
import { computeTitleNormKey } from '../../src/services/sqlite/dedup-store.js';

test('embedded NULs cannot shift content between observation hash fields', () => {
  expect(computeObservationContentHash('session', 'a\0b', 'c'))
    .not.toBe(computeObservationContentHash('session', 'a', 'b\0c'));
});

test('embedded NULs cannot shift content between tool hash fields', () => {
  expect(computeToolUseContentHash('tool', 'a\0b', 'c'))
    .not.toBe(computeToolUseContentHash('tool', 'a', 'b\0c'));
});

test('embedded NULs cannot shift a dedup identity between project and platform', () => {
  expect(computeTitleNormKey('a\0b', 'c', 'same'))
    .not.toBe(computeTitleNormKey('a', 'b\0c', 'same'));
});

test('ordinary tuples retain stored hash identities', () => {
  const legacy = (parts: string[], length: number) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, length);
  expect(computeObservationContentHash('session', 'title', 'body')).toBe(legacy(['session', 'title', 'body'], 16));
  expect(computeToolUseContentHash('tool', 'input', 'output')).toBe(legacy(['tool', 'input', 'output'], 16));
  expect(computeTitleNormKey('project', 'codex', 'Title!')).toBe(legacy(['project', 'codex', 'main', 'title'], 32));
});
