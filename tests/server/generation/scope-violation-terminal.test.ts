import { expect, test } from 'bun:test';
import { UnrecoverableError } from 'bullmq';
import { ServerGenerationScopeViolationError } from '../../../src/server/generation/ProviderObservationGenerator.js';

for (const reason of ['scope_mismatch', 'revoked_key'] as const) {
  test(`${reason} ends queue attempts immediately`, () => {
    const error = new ServerGenerationScopeViolationError(reason, `refused: ${reason}`);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(error.name).toBe('UnrecoverableError');
    expect(error.reason).toBe(reason);
    expect(error.message).toBe(`refused: ${reason}`);
  });
}
