import { describe, expect, it } from 'bun:test';
import { codexScreenList } from '../../src/shared/codex-screen-list.js';

const rendered = [
  '# Work state: your to-do lists and working state',
  '- [todo] give the repos the short rules',
  '- 12 more lines',
  '',
  '# [memindex] recent context · dev · eightly-os · 2026-12-19 4:47pm EST',
  'Mode: Code Development (code)',
  'Legend: 🎯session ●bugfix ◆feature',
  'Format: ID TIME TYPE TITLE',
  'Stats: 20 obs (5,629t read) | 345,015t work | 98% estimated savings',
  '',
  '### Oct 31, 2026',
  '99551 10:35p ○ Imogen Labs products: what is live, what is retired (applies to every repo)',
  '### Dec 15, 2026',
  '202470 8:16p ○ Backup client includes index-size parsing',
  '202471 8:22p ○ Note two',
  '202472 " ○ Note three shares the time above',
  '202473 8:23p ● Note four ⎇ fix/some-branch',
  '202474 " ○ Note five',
  '202475 " ○ Note six',
  '202476 " ○ Note seven',
  '202477 " ○ Note eight',
  '### Dec 16, 2026',
  'S19421 Review the specified commit range in read-only delegation mode and report actionable findings, a title that runs far past the screen width limit. (Dec 16 at 1:29 PM)',
  '**Investigated**: All 15 reviewable files were reviewed.',
  '',
  'Access 345k tokens of past work via get_observations([IDs]) or mem-search skill.',
].join('\n');

describe('codexScreenList', () => {
  it('names the project and branch, then the newest notes first', () => {
    const lines = codexScreenList(rendered)!.split('\n');
    expect(lines[0]).toBe('MemIndex · eightly-os (dev) · newest notes');
    expect(lines[1]).toStartWith('  Dec 16 1:29p ');
    expect(lines[2]).toBe('  Dec 15 8:23p  Note eight');
  });

  it('shows at most eight notes and counts the rest', () => {
    const lines = codexScreenList(rendered)!.split('\n');
    expect(lines.filter(line => /^  [A-Z][a-z]{2} \d/.test(line))).toHaveLength(8);
    expect(lines.at(-1)).toBe('  …and 2 more. Ask Codex to search memory for anything older.');
  });

  it('carries a ditto time forward and drops the branch tag', () => {
    const list = codexScreenList(rendered)!;
    expect(list).toContain('Dec 15 8:22p  Note three shares the time above');
    expect(list).toContain('Dec 15 8:23p  Note four');
    expect(list).not.toContain('⎇');
  });

  it('cuts long titles to one screen line', () => {
    const session = codexScreenList(rendered)!.split('\n')[1];
    expect(session.length).toBeLessThanOrEqual(2 + 14 + 90);
    expect(session).toEndWith('…');
  });

  it('keeps instructions, legend, stats and the session write-up off the list', () => {
    const list = codexScreenList(rendered)!;
    for (const hidden of ['Work state', 'give the repos', 'Legend', 'Stats', 'Investigated', 'Access 345k']) {
      expect(list).not.toContain(hidden);
    }
  });

  it('reads the header without a branch and the older plain header', () => {
    expect(codexScreenList('# [memindex] recent context · eightly-agent · 2026-12-19 5:11pm EST\n')).toBe('MemIndex · eightly-agent · no notes yet');
    expect(codexScreenList('# [eightly-site] recent context, 2026-12-19 5:11pm EST\n### Dec 1, 2026\n12 9:00a ○ Site note')).toBe(
      'MemIndex · eightly-site · newest notes\n  Dec 1 9:00a   Site note',
    );
  });

  it('returns null when there is no list to read', () => {
    expect(codexScreenList('context from worker')).toBeNull();
    expect(codexScreenList('')).toBeNull();
  });

  it('ignores colour codes', () => {
    expect(codexScreenList('\x1b[1m# [memindex] recent context · main · memindex · now\x1b[0m\n### Dec 19, 2026\n5 1:00p ○ A note')).toBe(
      'MemIndex · memindex (main) · newest notes\n  Dec 19 1:00p  A note',
    );
  });

  it('reads the summary time the renderer writes with a comma', () => {
    const list = codexScreenList('# [memindex] recent context · main · x · now\n### Dec 16, 2026\nS5 Ship the fix. (Dec 16, 1:29 PM)')!;
    expect(list).toBe('MemIndex · x (main) · newest notes\n  Dec 16 1:29p  Ship the fix.');
  });

  it('reads full-observation rows with a bold id and title, and keeps the next ditto time right', () => {
    const list = codexScreenList([
      '# [memindex] recent context · main · x · now',
      '### Dec 16, 2026',
      '1 9:00a ○ Early note',
      '**2** 4:05p ● **Bold full note**',
      '3 " ○ Ditto after the bold row',
    ].join('\n'))!;
    expect(list).toContain('Dec 16 4:05p  Bold full note');
    expect(list).toContain('Dec 16 4:05p  Ditto after the bold row');
    expect(list).not.toContain('**');
  });
});

