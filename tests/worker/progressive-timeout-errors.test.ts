import { describe, expect, it } from 'bun:test';
import { progressiveSearchToolError } from '../../src/shared/progressive-search.js';
import { WorkerRequestTimeoutError } from '../../src/shared/worker-request-timeout-error.js';

describe('progressive search timeout disclosure', () => {
  it('reports the typed local worker deadline', () => {
    const result = progressiveSearchToolError(new WorkerRequestTimeoutError(30000));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('The local worker did not answer within 30000ms.');
  });
  it.each(['chroma-mcp timed out after 5000ms: PRIVATE_x', 'Request timed out after 30000ms PRIVATE_y'])('masks backend timeout: %s', message => {
    const result = progressiveSearchToolError(new Error(message));
    expect(result.content[0].text).toContain('Memory retrieval failed');
    expect(result.content[0].text).not.toContain('PRIVATE_');
    expect(result.content[0].text).not.toContain('timed out');
  });
});
