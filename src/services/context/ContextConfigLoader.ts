
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths } from '../../shared/paths.js';
import { ModeManager } from '../domain/ModeManager.js';
import { logger } from '../../utils/logger.js';
import type { ContextConfig } from './types.js';
import { parseContextCountValue } from '../../shared/context-count.js';

function parseReinforcementAlpha(raw: string | undefined): number {
  const alpha = Number(raw);
  return Number.isFinite(alpha) && alpha > 0 ? alpha : 0;
}

function parseContextCount(key: string, raw: unknown, fallback: string): number {
  const count = parseContextCountValue(raw);
  if (count !== undefined) return count;
  if (raw !== undefined) {
    logger.warn('CONFIG', `${key} must be a whole number >= 0; using the default`, { value: raw, default: fallback });
  }
  return Number(fallback);
}

function parseCsvSetting(raw: string | undefined): string[] | null {
  const values = (raw ?? '').split(',').map(v => v.trim()).filter(v => v !== '');
  return values.length > 0 ? values : null;
}

function filterToActiveModeIds(settingKey: string, raw: string | undefined, modeIds: string[]): Set<string> {
  const configuredIds = parseCsvSetting(raw);
  if (!configuredIds) return new Set(modeIds);

  const validIds = configuredIds.filter(id => modeIds.includes(id));
  const discardedIds = configuredIds.filter(id => !modeIds.includes(id));
  if (discardedIds.length > 0) {
    logger.warn('CONFIG', `${settingKey} has ids not in the active mode; ignoring them`, {
      discardedIds: discardedIds.join(','),
      fallingBackToModeList: validIds.length === 0,
    });
  }
  return new Set(validIds.length > 0 ? validIds : modeIds);
}

export function loadContextConfig(): ContextConfig {
  const settingsPath = paths.settings();
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);

  const mode = ModeManager.getInstance().getActiveMode();
  const observationTypes = filterToActiveModeIds(
    'MEMINDEX_CONTEXT_OBSERVATION_TYPES',
    settings.MEMINDEX_CONTEXT_OBSERVATION_TYPES,
    mode.observation_types.map(t => t.id)
  );
  const observationConcepts = filterToActiveModeIds(
    'MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS',
    settings.MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS,
    mode.observation_concepts.map(c => c.id)
  );

  const defaults = SettingsDefaultsManager.getAllDefaults();
  const count = (key: 'MEMINDEX_CONTEXT_OBSERVATIONS' | 'MEMINDEX_CONTEXT_FULL_COUNT' | 'MEMINDEX_CONTEXT_SESSION_COUNT') =>
    parseContextCount(key, settings[key], defaults[key]);
  return {
    totalObservationCount: count('MEMINDEX_CONTEXT_OBSERVATIONS'),
    fullObservationCount: count('MEMINDEX_CONTEXT_FULL_COUNT'),
    sessionCount: count('MEMINDEX_CONTEXT_SESSION_COUNT'),
    showReadTokens: settings.MEMINDEX_CONTEXT_SHOW_READ_TOKENS === 'true',
    showWorkTokens: settings.MEMINDEX_CONTEXT_SHOW_WORK_TOKENS === 'true',
    showSavingsAmount: settings.MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT === 'true',
    showSavingsPercent: settings.MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT === 'true',
    observationTypes,
    observationConcepts,
    fullObservationField: settings.MEMINDEX_CONTEXT_FULL_FIELD as 'narrative' | 'facts',
    showLastSummary: settings.MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY === 'true',
    showLastMessage: settings.MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE === 'true',
    mainAgentOnly: settings.MEMINDEX_CONTEXT_MAIN_AGENT_ONLY !== 'false',
    reinforcementAlpha: parseReinforcementAlpha(settings.MEMINDEX_REINFORCE_ALPHA),
    branchMemory: settings.MEMINDEX_BRANCH_MEMORY_ENABLED !== 'false',
  };
}
