import { describe, expect, it } from 'bun:test';
import { parseEnv } from 'node:util';
import { serializeEnvFile } from '../../src/shared/EnvManager.js';

describe('serializeEnvFile quoting', () => {
  it('round-trips values containing double quotes, single quotes, spaces, # and =', () => {
    const input = {
      DOUBLE_QUOTED: 'a "b c',
      SINGLE_QUOTED: "a 'b c",
      WITH_HASH: 'tok#123',
      PLAIN: 'sk-plain-value',
    };
    const serialized = serializeEnvFile(input);
    const parsed = parseEnv(serialized);
    expect(parsed).toEqual(input);
  });
});
