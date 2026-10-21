
import type { ContextConfig, TokenEconomics } from '../types.js';
import { shouldShowContextEconomics } from '../TokenCalculator.js';
import { loadProjectEnvironments } from '../../../utils/project-name.js';
import * as Agent from '../formatters/AgentFormatter.js';
import * as Human from '../formatters/HumanFormatter.js';

function projectHeaderLabel(project: string): string {
  return loadProjectEnvironments().some(environment => environment.name === project)
    ? `${project} (environment)`
    : project;
}

export function renderHeader(
  project: string,
  economics: TokenEconomics,
  config: ContextConfig,
  forHuman: boolean,
  headerTime?: string
): string[] {
  const output: string[] = [];
  const fetchByIdSupported = config.fetchByIdSupported !== false;
  const projectDisplay = projectHeaderLabel(project);

  if (forHuman) {
    output.push(...Human.renderHumanHeader(projectDisplay, headerTime));
  } else {
    output.push(...Agent.renderAgentHeader(projectDisplay, headerTime));
  }

  if (forHuman) {
    output.push(...Human.renderHumanLegend());
  } else {
    output.push(...Agent.renderAgentLegend(fetchByIdSupported));
  }

  if (forHuman) {
    output.push(...Human.renderHumanColumnKey());
    output.push(...Human.renderHumanContextIndex(fetchByIdSupported));
  }

  if (shouldShowContextEconomics(config)) {
    if (forHuman) {
      output.push(...Human.renderHumanContextEconomics(economics, config));
    } else {
      output.push(...Agent.renderAgentContextEconomics(economics, config));
    }
  }

  return output;
}
