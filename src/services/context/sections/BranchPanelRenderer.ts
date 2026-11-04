import type { BranchPanel, ContextConfig } from '../types.js';
import { colors } from '../types.js';
import { ModeManager } from '../../domain/ModeManager.js';
import { formatContextReferenceId } from '../formatters/id-display.js';

const PIN_TITLE_MAX = 70;
const PIN_WHY_MAX = 80;

const BRANCH_DISPLAY_MAX = 60;
const PROJECT_DISPLAY_MAX = 80;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// Control characters (including newlines and escape), line and paragraph separators, and
// invisible or direction-changing marks. Branch names and pin reasons are text someone else
// can write, so none of these may reach the model's context.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g;

/** One line of plain text, at most `max` characters. */
export function safeText(text: string, max: number): string {
  return truncate(text.replace(UNSAFE_TEXT, ' ').replace(/\s+/g, ' ').trim(), max);
}

export function panelTitle(project: string, branch: string | null, headerTime: string): string {
  return ['[memindex] recent context', branch ? safeText(branch, BRANCH_DISPLAY_MAX) : null, safeText(project, PROJECT_DISPLAY_MAX), headerTime].filter(Boolean).join(' · ');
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
    const title = safeText(pin.title || '', PIN_TITLE_MAX) || 'Untitled';
    const gone = pin.gone ? ` [branch gone: ${safeText(pin.gone, BRANCH_DISPLAY_MAX)}]` : '';
    const shared = pin.shared && !pin.gone ? ' [shared]' : '';
    const head = `${modes.getTypeIcon(pin.type)} ${title}${shared}${gone}`;
    output.push(forHuman ? `${colors.dim}${id}${colors.reset} ${head}` : `${id} ${head}`);
    const reason = pin.why ? safeText(pin.why, PIN_WHY_MAX) : '';
    if (reason) {
      const why = `   ↳ why: ${JSON.stringify(reason)}`;
      output.push(forHuman ? `${colors.dim}${why}${colors.reset}` : why);
    }
  }
  output.push('');
  return output;
}

export function otherBranchSuffix(obsBranch: string | null | undefined, currentBranch: string | null | undefined): string {
  return obsBranch && currentBranch && obsBranch !== currentBranch ? ` ⎇ ${safeText(obsBranch, BRANCH_DISPLAY_MAX)}` : '';
}
