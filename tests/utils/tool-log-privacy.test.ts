import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../src/utils/logger.js';
import { observationHandler } from '../../src/cli/handlers/observation.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';

const spies: Array<ReturnType<typeof spyOn>> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

describe('tool log privacy (AMEM-247 F38/F44)', () => {
  it('logs only the tool name at the observation hook', async () => {
    const log = spyOn(logger, 'dataIn').mockImplementation(() => {});
    spies.push(log);
    await expect(observationHandler.execute({ sessionId: 'log-test', platform: 'claude-code',
      toolName: 'Bash', toolInput: { command: 'echo private-command-text' } })).rejects.toThrow('Missing cwd');
    expect(log.mock.calls[0][1]).toBe('PostToolUse: Bash');
  });

  it.each([
    ['Bash', { command: 'echo private-command-text' }],
    ['WebFetch', { url: 'https://example.test/private-document' }],
  ])('logs only the tool name when queueing %s', (toolName, toolInput) => {
    const log = spyOn(logger, 'info').mockImplementation(() => {});
    spies.push(log);
    const manager = new SessionManager({} as any);
    (manager as any).sessions.set(1, { sessionDbId: 1 });
    manager.queueObservation(1, { tool_name: toolName as string, tool_input: toolInput, tool_response: {}, prompt_number: 1 });
    const message = log.mock.calls.find(call => call[0] === 'QUEUE')![1];
    expect(message).toContain('tool=' + toolName + ' |');
    expect(message).not.toContain('private-command-text');
    expect(message).not.toContain('private-document');
  });
});
