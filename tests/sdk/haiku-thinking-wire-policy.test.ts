import { expect, test } from 'bun:test';
import { buildHardenedSdkOptions } from '../../src/sdk/hardened-options.js';

for (const model of ['haiku', 'claude-haiku-5-5', 'claude-haiku-5-5-20261201[1m]']) {
  test(`native ${model} keeps disabled thinking on the wire`, () => {
    const options = buildHardenedSdkOptions({ source: 'Observer', model, env: {}, pathToClaudeCodeExecutable: '/fixture/claude' });
    expect(typeof options.settings).toBe('string');
    const settings = JSON.parse(options.settings as string);
    expect(settings.env.CLAUDE_CODE_DISABLE_THINKING).toBe('1');
    expect(JSON.parse(settings.env.CLAUDE_CODE_EXTRA_BODY)).toEqual({ thinking: { type: 'disabled' } });
  });
}
test('gateways, knowledge sessions and omitted thinking keep their own policy', () => {
  for (const input of [
    { source: 'Observer' as const, env: { ANTHROPIC_BASE_URL: 'https://gateway.example' } },
    { source: 'Observer' as const, env: { CLAUDE_CODE_USE_BEDROCK: '1' } },
    { source: 'KnowledgeAgent' as const, env: {} },
    { source: 'Observer' as const, env: {}, omitThinking: true },
  ]) {
    expect(buildHardenedSdkOptions({ ...input, model: 'haiku', pathToClaudeCodeExecutable: '/fixture/claude' }).settings).toBeUndefined();
  }
});
