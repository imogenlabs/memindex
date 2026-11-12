import type { BranchPanel, ContextConfig, Observation } from '../types.js';
import { colors } from '../types.js';
import { ModeManager } from '../../domain/ModeManager.js';
import { formatContextReferenceId } from '../formatters/id-display.js';
import { panelTitle, renderPanelStats, safeText } from './BranchPanelRenderer.js';

const TERMINAL_PANEL_MAX_BYTES = 1_999;

function clip(text: string, max: number): string {
  const chars = Array.from(safeText(text, Number.MAX_SAFE_INTEGER));
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}

/** The terminal gets an at-a-glance panel; the agent keeps its full context. */
export function renderTerminalPanel(
  project: string,
  observations: Observation[],
  panel: BranchPanel | null,
  config: Pick<ContextConfig, 'fetchByIdSupported'>,
  headerTime: string,
  source: string,
  forHuman: boolean,
): string {
  const paint = (text: string, style: string) => forHuman ? `${style}${text}${colors.reset}` : text;
  const branch = panel?.branch ?? null;
  const pins = branch ? panel!.pins : [];
  const pinned = new Set(pins.map(pin => String(pin.id)));
  const newest = observations
    .filter(note => !pinned.has(String(note.id)))
    .sort((a, b) => b.created_at_epoch - a.created_at_epoch);
  // A branch with no notes yet (a new branch, or a detached HEAD) shows the project's newest instead of nothing.
  const onBranch = branch ? newest.filter(note => note.branch === branch) : newest;
  const recent = (onBranch.length ? onBranch : newest).slice(0, 5);
  const modes = ModeManager.getInstance();
  const row = (note: Pick<Observation, 'id' | 'type' | 'title'>, titleMax: number) =>
    `${paint(`#${clip(formatContextReferenceId(note.id, config), 40)}`, colors.dim)} ${modes.getTypeIcon(note.type)} ${clip(note.title || 'Untitled', titleMax)}`;
  const header = [paint(panelTitle(project, branch, headerTime), colors.bright + colors.cyan)];
  if (branch) header.push(...renderPanelStats(panel!, source, forHuman).slice(0, 1));

  const render = (pinMax: number, noteCount: number, pinCount = pins.length) => {
    const output = [...header];
    if (pins.length) {
      output.push('', paint('📌 Pinned on this branch', colors.bright));
      for (const pin of pins.slice(0, pinCount)) {
        const suffix = pin.gone ? ` [branch gone: ${clip(pin.gone, pinMax)}]` : pin.shared ? ' [shared]' : '';
        output.push(row(pin, pinMax) + suffix);
        const why = pin.why ? clip(pin.why, Math.min(80, pinMax)) : '';
        if (why) output.push(paint(`   ↳ why: ${JSON.stringify(why)}`, colors.dim));
      }
      if (pinCount < pins.length) output.push(paint(`+${pins.length - pinCount} more pinned`, colors.dim));
    }
    if (noteCount) output.push('', ...recent.slice(0, noteCount).map(note => row(note, 90)));
    return output.join('\n');
  };

  // Preserve pins first. Drop the oldest recent rows, then shorten verbose pins
  // (including reasons), then drop the last pins until UTF-8 text and ANSI codes fit.
  let noteCount = recent.length;
  let pinMax = 90;
  let text = render(pinMax, noteCount);
  while (Buffer.byteLength(text) > TERMINAL_PANEL_MAX_BYTES && noteCount > 0) {
    text = render(pinMax, --noteCount);
  }
  while (Buffer.byteLength(text) > TERMINAL_PANEL_MAX_BYTES && pinMax > 1) {
    text = render(--pinMax, noteCount);
  }
  let pinCount = pins.length;
  while (Buffer.byteLength(text) > TERMINAL_PANEL_MAX_BYTES && pinCount > 0) {
    text = render(pinMax, noteCount, --pinCount);
  }
  return text;
}
