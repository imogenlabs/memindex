import { SAVINGS_ASSUMPTION } from '../../../shared/savings-copy.js';

import type {
  BranchPanel,
  ContextConfig,
  Observation,
  SessionSummary,
  TokenEconomics,
  PriorMessages,
} from '../types.js';
import { ModeManager } from '../../domain/ModeManager.js';
import { formatObservationTokenDisplay } from '../TokenCalculator.js';
import { formatHeaderDateTime, compactTime } from '../../../shared/timeline-formatting.js';
import { formatContextReferenceId } from './id-display.js';
import { otherBranchSuffix, panelTitle } from '../sections/BranchPanelRenderer.js';

function formatActiveMode(): string {
  const manager = ModeManager.getInstance();
  const mode = manager.getActiveMode();
  return `${mode.name} (${manager.getActiveModeId()})`;
}

export function renderAgentHeader(project: string, headerTime: string = formatHeaderDateTime(), panel?: BranchPanel | null): string[] {
  const title = panel ? panelTitle(project, panel.branch, headerTime) : `[${project}] recent context, ${headerTime}`;
  return [
    `# ${title}`,
    `Mode: ${formatActiveMode()}`,
    ''
  ];
}

export function renderAgentLegend(fetchByIdSupported: boolean = true): string[] {
  const mode = ModeManager.getInstance().getActiveMode();
  const typeLegendItems = mode.observation_types.map(t => `${t.emoji}${t.id}`).join(' ');

  const fetchLine = fetchByIdSupported
    ? `Fetch details: get_observations([IDs]) | Search: mem-search skill`
    : `Fetch details: observation_search by title (short refs are display-only)`;

  return [
    `Legend: 🎯session ${typeLegendItems}`,
    `Format: ID TIME TYPE TITLE`,
    fetchLine,
    ''
  ];
}

export function renderAgentContextEconomics(
  economics: TokenEconomics,
  config: ContextConfig
): string[] {
  const output: string[] = [];

  const parts: string[] = [
    `${economics.totalObservations} obs (${economics.totalReadTokens.toLocaleString()}t read)`,
    `${economics.totalDiscoveryTokens.toLocaleString()}t work`
  ];

  if (economics.totalDiscoveryTokens > 0) {
    if (config.showSavingsAmount) {
      parts.push(`${economics.savings.toLocaleString()}t estimated savings`);
    }
    if (config.showSavingsPercent) {
      parts.push(`${economics.savingsPercent}% estimated savings`);
    }
  }

  output.push(`Stats: ${parts.join(' | ')}`);
  if (economics.totalDiscoveryTokens > 0 && (config.showSavingsAmount || config.showSavingsPercent)) {
    output.push(SAVINGS_ASSUMPTION);
  }
  output.push('');

  return output;
}

export function renderAgentDayHeader(day: string): string[] {
  return [
    `### ${day}`,
  ];
}


export function renderAgentTableRow(
  obs: Observation,
  timeDisplay: string,
  config: ContextConfig
): string {
  const title = obs.title || 'Untitled';
  const icon = ModeManager.getInstance().getTypeIcon(obs.type);
  const time = timeDisplay ? compactTime(timeDisplay) : '"';
  const refId = formatContextReferenceId(obs.id, config);

  return `${refId} ${time} ${icon} ${title}${otherBranchSuffix(obs.branch, config.currentBranch)}`;
}

export function renderAgentFullObservation(
  obs: Observation,
  timeDisplay: string,
  detailField: string | null,
  config: ContextConfig
): string[] {
  const output: string[] = [];
  const title = obs.title || 'Untitled';
  const icon = ModeManager.getInstance().getTypeIcon(obs.type);
  const time = timeDisplay ? compactTime(timeDisplay) : '"';
  const { readTokens, discoveryDisplay } = formatObservationTokenDisplay(obs, config);
  const refId = formatContextReferenceId(obs.id, config);

  output.push(`**${refId}** ${time} ${icon} **${title}**`);
  if (detailField) {
    output.push(detailField);
  }

  const tokenParts: string[] = [];
  if (config.showReadTokens) {
    tokenParts.push(`~${readTokens}t`);
  }
  if (config.showWorkTokens) {
    tokenParts.push(discoveryDisplay);
  }
  if (tokenParts.length > 0) {
    output.push(tokenParts.join(' '));
  }
  output.push('');

  return output;
}

export function renderAgentSummaryItem(
  summary: { id: number | string; request: string | null },
  formattedTime: string,
  config: Pick<ContextConfig, 'fetchByIdSupported'> = {}
): string[] {
  return [
    `S${formatContextReferenceId(summary.id, config)} ${summary.request || 'Session started'} (${formattedTime})`,
  ];
}

export function renderAgentSummaryField(label: string, value: string | null): string[] {
  if (!value) return [];
  return [`**${label}**: ${value}`, ''];
}

export function renderAgentPreviouslySection(priorMessages: PriorMessages): string[] {
  if (!priorMessages.assistantMessage) return [];

  return [
    '',
    '---',
    '',
    `**Previously**`,
    '',
    `A: ${priorMessages.assistantMessage}`,
    ''
  ];
}

export function renderAgentFooter(
  totalDiscoveryTokens: number,
  totalReadTokens: number,
  fetchByIdSupported: boolean = true
): string[] {
  const workTokensK = Math.round(totalDiscoveryTokens / 1000);
  const accessPath = fetchByIdSupported
    ? 'get_observations([IDs]) or mem-search skill'
    : 'observation_search';
  return [
    '',
    `Access ${workTokensK}k tokens of past work via ${accessPath}.`
  ];
}

export function renderAgentEmptyState(project: string, headerTime: string = formatHeaderDateTime(), panel?: BranchPanel | null): string {
  const title = panel ? panelTitle(project, panel.branch, headerTime) : `[${project}] recent context, ${headerTime}`;
  return `# ${title}\nMode: ${formatActiveMode()}\n\nNo previous sessions found.`;
}
