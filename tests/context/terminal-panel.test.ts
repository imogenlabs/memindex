import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHash } from 'crypto';
import { renderContextFromRows } from '../../src/services/context/ContextBuilder.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { CONTEXT_HEADER_TIME_PLACEHOLDER, CONTEXT_SOURCE_PLACEHOLDER } from '../../src/shared/context-cache.js';
import type { BranchPanel, ContextConfig, Observation } from '../../src/services/context/types.js';

const config: ContextConfig = {
  totalObservationCount: 60, fullObservationCount: 0, sessionCount: 0,
  showReadTokens: true, showWorkTokens: true, showSavingsAmount: true, showSavingsPercent: true,
  observationTypes: new Set(['discovery']), observationConcepts: new Set(),
  fullObservationField: 'narrative', showLastSummary: false, showLastMessage: false, mainAgentOnly: true,
};
const panel: BranchPanel = {
  branch: 'feature/payment', onBranch: 38, onProject: 232,
  pins: [{ id: 411, type: 'decision', title: 'Payment strategy', why: 'Keep the agreed contract', shared: true }],
};
const note = (id: number, branch: string | null = panel.branch, title = `Recent note ${id}`): Observation => ({
  id, branch, title, type: 'discovery', project: 'shop', memory_session_id: 'panel-memory',
  subtitle: null, narrative: 'Full narrative stays with the agent', facts: null, concepts: null,
  files_read: null, files_modified: null, discovery_tokens: 100,
  created_at: new Date(1_790_000_000_000 + id * 60_000).toISOString(),
  created_at_epoch: 1_790_000_000_000 + id * 60_000,
});
const input = { includeHealthWarning: false, includePriorMessage: false, timePlaceholders: true };
const scope = { config, cwd: '/not-a-repo', project: 'shop' };
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');
const fixed = (text: string) => plain(text)
  .replaceAll(CONTEXT_HEADER_TIME_PLACEHOLDER, '4:12pm')
  .replaceAll(CONTEXT_SOURCE_PLACEHOLDER, 'startup');
const terminal = (observations: Observation[], branchPanel: BranchPanel | null = panel, forHuman = true) =>
  renderContextFromRows({ observations, summaries: [], panel: branchPanel },
    { ...input, terminalPanel: true }, forHuman, scope).text;

let oldTz: string | undefined;
beforeAll(() => {
  oldTz = process.env.TZ;
  process.env.TZ = 'UTC';
  ModeManager.getInstance().loadMode('code');
});
afterAll(() => { if (oldTz === undefined) delete process.env.TZ; else process.env.TZ = oldTz; });

describe('short terminal branch panel', () => {
  it('shows pins with reasons followed by only the five newest branch notes', () => {
    const observations = [note(1), note(9, 'other'), note(4), note(3), note(7), note(2), note(6), note(5)];
    expect(fixed(terminal(observations))).toBe([
      '[memindex] recent context · feature/payment · shop · 4:12pm',
      'tagged: 38 on branch · 232 on project · source: startup',
      '', '📌 Pinned on this branch', '#411 ⚖ Payment strategy [shared]',
      '   ↳ why: "Keep the agreed contract"', '',
      '#7 ○ Recent note 7', '#6 ○ Recent note 6', '#5 ○ Recent note 5',
      '#4 ○ Recent note 4', '#3 ○ Recent note 3',
    ].join('\n'));
    expect(terminal(observations)).toContain('\x1b[');
    expect(terminal(observations, panel, false)).not.toContain('\x1b[');
  });

  it('omits the pinned heading when there are no pins', () => {
    expect(fixed(terminal([note(1)], { ...panel, pins: [] }))).toBe([
      '[memindex] recent context · feature/payment · shop · 4:12pm',
      'tagged: 38 on branch · 232 on project · source: startup', '', '#1 ○ Recent note 1',
    ].join('\n'));
  });

  for (const branchPanel of [null, { ...panel, branch: null }]) {
    it(`uses the short project-only shape without a repo or branch memory (${branchPanel === null ? 'off' : 'no repo'})`, () => {
      expect(fixed(terminal([note(1)], branchPanel))).toBe(
        '[memindex] recent context · shop · 4:12pm\n\n#1 ○ Recent note 1');
    });
  }

  it('renders only the header and counts for an empty branch', () => {
    expect(fixed(terminal([], { ...panel, pins: [] }))).toBe(
      '[memindex] recent context · feature/payment · shop · 4:12pm\ntagged: 38 on branch · 232 on project · source: startup');
  });

  it("shows the project's newest notes when the branch has none yet (new branch or detached HEAD)", () => {
    expect(fixed(terminal([note(1, 'main'), note(3, null), note(2, 'other')], { ...panel, pins: [] }))).toBe([
      '[memindex] recent context · feature/payment · shop · 4:12pm',
      'tagged: 38 on branch · 232 on project · source: startup', '',
      '#3 ○ Recent note 3', '#2 ○ Recent note 2', '#1 ○ Recent note 1',
    ].join('\n'));
  });

  it('drops the last pins and says how many when shortening pins is not enough', () => {
    const pins = Array.from({ length: 200 }, (_, i) => ({ ...panel.pins[0], id: 1000 + i, title: `PIN_${i}` }));
    const text = terminal([note(1)], { ...panel, pins });
    expect(Buffer.byteLength(text)).toBeLessThan(2_000);
    expect(plain(text)).toContain('#1000 ');
    expect(plain(text)).toMatch(/\+\d+ more pinned/);
    expect(plain(text)).not.toContain('#1199 ');
  });

  it('caps UTF-8 bytes including ANSI and drops the oldest notes before pins', () => {
    const observations = Array.from({ length: 60 }, (_, i) => note(i + 1, panel.branch, `NOTE_${i + 1} ` + '界😀'.repeat(100)));
    const pins = Array.from({ length: 6 }, (_, i) => ({ ...panel.pins[0], id: 400 + i,
      title: `PIN_${i} ` + '界😀'.repeat(100), why: '理由😀'.repeat(100) }));
    const text = terminal(observations, { ...panel, pins });
    expect(Buffer.byteLength(text)).toBeLessThan(2_000);
    expect(text).toContain('…');
    for (let i = 0; i < 6; i++) expect(text).toContain(`PIN_${i}`);
    const visible = [...plain(text).matchAll(/NOTE_(\d+)/g)].map(match => Number(match[1]));
    expect(visible).toEqual([60, 59, 58, 57, 56].slice(0, visible.length));
    expect(text).not.toMatch(/Mode:|Legend:|Stats:|Fetch details:|narrative|\ufffd/);
  });

  it('truncates long titles to 90 characters and drops rows from the end', () => {
    const observations = Array.from({ length: 60 }, (_, i) => note(i + 1, panel.branch, `NOTE_${i + 1} ` + '😀'.repeat(100)));
    const text = terminal(observations, { ...panel, pins: [] });
    expect(Buffer.byteLength(text)).toBeLessThan(2_000);
    const rows = plain(text).split('\n').filter(line => line.startsWith('#'));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Array.from(row.replace(/^#\d+ ○ /, ''))).toHaveLength(90);
      expect(row).toEndWith('…');
    }
    expect(rows.map(row => Number(row.match(/NOTE_(\d+)/)![1])))
      .toEqual([60, 59, 58, 57, 56].slice(0, rows.length));
  });

  it('keeps the agent render byte-for-byte equal to the estimated savings baseline', () => {
    const rows = { observations: [note(1), note(2), note(3)], summaries: [], panel };
    const model = renderContextFromRows(rows, input, false, scope).text;
    const bytes = model.replaceAll(CONTEXT_HEADER_TIME_PLACEHOLDER, '<HEADER>')
      .replaceAll(CONTEXT_SOURCE_PLACEHOLDER, '<SOURCE>');
    // MemIndex model format, including estimated savings and memory recall instructions, in UTC.
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('34bd57cdd8eaaec44b9b2c1eaa5a48302bc2dfaaabd1a1ca2b9b027014cd280d');
  });
});
