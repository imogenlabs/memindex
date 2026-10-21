import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';

const TIER_PATTERN = /^\$TIER:(fast|smart|simple|summary)$/;

export function resolveTierAlias(model: string, settings: SettingsDefaults): string {
  const match = TIER_PATTERN.exec(model);
  if (!match) return model;

  switch (match[1]) {
    case 'fast':
      return settings.MEMINDEX_TIER_FAST_MODEL || 'haiku';
    case 'smart':
      return settings.MEMINDEX_TIER_SMART_MODEL || 'sonnet';
    case 'simple':
      return settings.MEMINDEX_TIER_SIMPLE_MODEL || 'haiku';
    case 'summary':
      return settings.MEMINDEX_TIER_SUMMARY_MODEL || settings.MEMINDEX_MODEL;
    default:
      return model;
  }
}

export function resolveSummaryTierModel(currentModel: string, settings: SettingsDefaults): string {
  if (settings.MEMINDEX_TIER_ROUTING_ENABLED === 'false') {
    return currentModel;
  }

  return settings.MEMINDEX_TIER_SUMMARY_MODEL || currentModel;
}
