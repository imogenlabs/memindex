import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { logger } from '../utils/logger.js';
import { parseJsonWithBom } from './atomic-json.js';

export type ObservedBilling =
  | 'max'
  | 'pro'
  | 'team'
  | 'enterprise'
  | 'subscription'
  | 'api_key'
  | 'bedrock'
  | 'vertex'
  | 'foundry'
  | 'unknown';

type SubscriptionTier = 'max' | 'pro' | 'team' | 'enterprise';

const KNOWN_SUBSCRIPTION_TIERS = new Set<string>(['max', 'pro', 'team', 'enterprise']);

function isKnownSubscriptionTier(tier: string): tier is SubscriptionTier {
  return KNOWN_SUBSCRIPTION_TIERS.has(tier);
}

interface ClaudeJsonBillingFields {
  oauthAccount?: { organizationType?: unknown };
  customApiKeyResponses?: { approved?: unknown };
}

export function claudeJsonPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR
    ? join(env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(homedir(), '.claude.json');
}

function isTruthyEnv(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

function projectBillingFields(parsed: unknown): ClaudeJsonBillingFields {
  if (!parsed || typeof parsed !== 'object') return {};
  const { oauthAccount, customApiKeyResponses } = parsed as {
    oauthAccount?: { organizationType?: unknown } | null;
    customApiKeyResponses?: { approved?: unknown } | null;
  };
  return {
    oauthAccount: oauthAccount ? { organizationType: oauthAccount.organizationType } : undefined,
    customApiKeyResponses: customApiKeyResponses
      ? { approved: customApiKeyResponses.approved }
      : undefined,
  };
}

function readClaudeJsonBillingFields(claudeJsonFile: string): ClaudeJsonBillingFields {
  if (!existsSync(claudeJsonFile)) return {};
  let parsed: unknown;
  try {
    parsed = parseJsonWithBom(readFileSync(claudeJsonFile, 'utf-8'));
  } catch (error) {
    logger.debug('HOOK', 'observed-billing: could not read or parse .claude.json, treating as no account', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return {};
  }
  return projectBillingFields(parsed);
}

function isApiKeyApproved(fields: ClaudeJsonBillingFields, apiKey: string): boolean {
  const approved = fields.customApiKeyResponses?.approved;
  return Array.isArray(approved) && approved.includes(apiKey.slice(-20));
}

function organizationTier(fields: ClaudeJsonBillingFields): ObservedBilling | undefined {
  const organizationType = fields.oauthAccount?.organizationType;
  if (typeof organizationType !== 'string') return undefined;
  const tier = organizationType.replace(/^claude_/, '');
  return isKnownSubscriptionTier(tier) ? tier : 'subscription';
}

export function detectObservedBilling(
  env: NodeJS.ProcessEnv = process.env,
  claudeJsonFile: string = claudeJsonPath(env),
): ObservedBilling {
  if (isTruthyEnv(env.CLAUDE_CODE_USE_BEDROCK)) return 'bedrock';
  if (isTruthyEnv(env.CLAUDE_CODE_USE_VERTEX)) return 'vertex';
  if (isTruthyEnv(env.CLAUDE_CODE_USE_FOUNDRY)) return 'foundry';

  const fields = readClaudeJsonBillingFields(claudeJsonFile);
  const hasAccount = !!fields.oauthAccount;

  const apiKey = env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN;
  if (apiKey && (!hasAccount || isApiKeyApproved(fields, apiKey))) return 'api_key';

  const tier = organizationTier(fields);
  if (tier) return tier;

  if (hasAccount || isTruthyEnv(env.CLAUDE_CODE_OAUTH_TOKEN)) return 'subscription';

  return 'unknown';
}
