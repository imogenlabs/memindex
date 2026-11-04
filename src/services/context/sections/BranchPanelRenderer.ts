import type { BranchPanel, ContextConfig } from '../types.js';
import { colors } from '../types.js';
import { ModeManager } from '../../domain/ModeManager.js';
import { formatContextReferenceId } from '../formatters/id-display.js';

const PIN_TITLE_MAX = 70;
const PIN_WHY_MAX = 80;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function panelTitle(project: string, branch: string | null, headerTime: string): string {
  return ['[memindex] recent context', branch, project, headerTime].filter(Boolean).join(' · ');
}

export function renderPanelStats(panel: BranchPanel, source: string, forHuman: boolean): string[] {
  const counts = panel.branch === null
    ? `notes: ${panel.onProject} on project`
    : `tagged: ${panel.onBranch} on branch · ${panel.onProject} on project`;
  const line = `${counts} · source: ${source}`;
  return [forHuman ? `${colors.dim}${line}${colors.reset}` : line, ''];
}

export function renderPinnedSection(panel: BranchPanel, config: Pick<ContextConfig, 'fetchByIdSupported'>, forHuman: boolean): string[] {
  if (panel.pins.length === 0) return [];
  const heading = panel.branch === null ? '📌 Pinned' : '📌 Pinned on this branch';
  const output = [forHuman ? `${colors.bright}${heading}${colors.reset}` : heading];
  const modes = ModeManager.getInstance();
  for (const pin of panel.pins) {
    const id = `#${formatContextReferenceId(pin.id, config)}`;
    const title = truncate(pin.title?.trim() || 'Untitled', PIN_TITLE_MAX);
    const shared = pin.shared ? ' [shared]' : '';
    const head = `${modes.getTypeIcon(pin.type)} ${title}${shared}`;
    output.push(forHuman ? `${colors.dim}${id}${colors.reset} ${head}` : `${id} ${head}`);
    if (pin.why) {
      const why = `   ↳ ${truncate(pin.why, PIN_WHY_MAX)}`;
      output.push(forHuman ? `${colors.dim}${why}${colors.reset}` : why);
    }
  }
  output.push('');
  return output;
}

export function otherBranchSuffix(obsBranch: string | null | undefined, currentBranch: string | null | undefined): string {
  return obsBranch && currentBranch && obsBranch !== currentBranch ? ` ⎇ ${obsBranch}` : '';
}
