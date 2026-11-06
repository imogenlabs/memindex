import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { paths } from './paths.js';
import { parseJsonWithBom } from './atomic-json.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { hasAnthropicApiKey, hasAnthropicAuthToken } from './EnvManager.js';
import { readEnvOAuthToken, resolveClaudeCredentialProfile } from './oauth-token.js';
import {
  CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS,
  getDependencyStatus,
  isDependencyStatusInCooldown,
} from './dependency-health.js';
import { getClaudeFallbackReadinessOverride } from './claude-fallback-readiness-override.js';

function claudeJsonHasSignedInAccount(claudeJsonFile: string): boolean {
  if (!existsSync(claudeJsonFile)) return false;
  try {
    const parsed = parseJsonWithBom<{ oauthAccount?: unknown }>(readFileSync(claudeJsonFile, 'utf-8'));
    return Boolean(parsed && typeof parsed === 'object' && parsed.oauthAccount);
  } catch {
    return false;
  }
}

export function hasClaudeCredentials(): boolean {
  if (hasAnthropicApiKey() || hasAnthropicAuthToken()) return true;
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN || readEnvOAuthToken().kind === 'present') return true;
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const profile = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);
  if (existsSync(join(profile.configDir, '.credentials.json'))) return true;
  const claudeJson = profile.explicitConfigDir
    ? join(profile.configDir, '.claude.json')
    : join(homedir(), '.claude.json');
  return claudeJsonHasSignedInAccount(claudeJson);
}

function detectClaudeFallbackReadiness(): boolean {
  const cli = getDependencyStatus('claude_cli');
  if (cli?.kind === 'setup_required' && isDependencyStatusInCooldown(cli, CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS)) {
    return false;
  }
  return hasClaudeCredentials();
}

export function canClaudeServeAsFallback(): boolean {
  return (getClaudeFallbackReadinessOverride() ?? detectClaudeFallbackReadiness)();
}

export { setClaudeFallbackReadinessForTesting } from './claude-fallback-readiness-override.js';
