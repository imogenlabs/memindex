import { createHash } from 'crypto';
import { statSync } from 'fs';
import { join } from 'path';
import { paths } from './paths.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { loadMemIndexEnv } from './EnvManager.js';
import { readEnvFileOAuthToken, resolveClaudeCredentialProfile } from './oauth-token.js';

let override: (() => string) | null = null;

export function setCredentialFingerprintForTesting(resolver: (() => string) | null): void {
  override = resolver;
}

export function claudeCredentialFingerprint(): string {
  if (override) return override();
  const env = loadMemIndexEnv();
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const profile = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);
  let signInFile = '';
  try {
    signInFile = String(statSync(join(profile.configDir, '.credentials.json')).mtimeMs);
  } catch {
  }
  const parts = [
    env.ANTHROPIC_API_KEY ?? '',
    env.ANTHROPIC_AUTH_TOKEN ?? '',
    readEnvFileOAuthToken() ?? '',
    process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '',
    signInFile,
  ];
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 16);
}
