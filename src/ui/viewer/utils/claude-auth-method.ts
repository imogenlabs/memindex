export const CLAUDE_AUTH_METHODS = ['subscription', 'api-key', 'gateway', 'cli'] as const;

export type ClaudeAuthMethod = (typeof CLAUDE_AUTH_METHODS)[number];

export const DEFAULT_CLAUDE_AUTH_METHOD: ClaudeAuthMethod = 'subscription';

export function claudeProviderOptionLabel(authMethod: string | undefined): string {
  switch (authMethod) {
    case 'api-key':
      return 'Claude (uses an API key)';
    case 'gateway':
      return 'Claude (via a gateway)';
    case 'cli':
      return 'Claude (via Claude Code CLI)';
    case 'subscription':
    default:
      return 'Claude (uses your Claude account)';
  }
}
