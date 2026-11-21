import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { applyProposals, DistillWriteError, ruleLine, SECTION_END, SECTION_START, spliceSection } from '../../src/services/distill/apply.js';
import { groupByNearest, groupByWords, shareWording, type DistillNote } from '../../src/services/distill/group.js';
import { buildProposals, extractSteps, statedDecision } from '../../src/services/distill/propose.js';
import { runDistill, parseDistillArgs } from '../../src/npx-cli/commands/distill.js';
import { serverSource, type DistillSource } from '../../src/services/distill/sources.js';
import type { ServerSearchObservationsRequest } from '../../src/services/hooks/server-client.js';

const note = (id: number, type: string, title: string, text = '', epoch = id): DistillNote => ({ id: String(id), type, title, text, epoch });

const NOTES = [
  note(1, 'decision', 'Decision: store money as integer cents', 'Floats drifted in the invoice totals, so cents are integers.'),
  note(2, 'decision', 'Keep money in integer cents', 'Invoice totals drifted with floats; integers fix it.'),
  note(3, 'bugfix', 'Totals were off by a cent: use integer cents', 'Rounding with floats broke totals.'),
  note(4, 'decision', 'Use tabs in the Makefile', 'Make needs tabs.'),
  note(5, 'discovery', 'Not a decision', 'one-off'),
];

describe('grouping', () => {
  it('needs the notes to be near each other both ways', () => {
    const nearest = new Map([['1', ['2', '3']], ['2', ['1', '3']], ['3', ['1', '2']], ['4', ['1']]]);
    expect(groupByNearest(['1', '2', '3', '4'], nearest)).toEqual([['1', '2', '3']]);
  });
  it('does not group by one-way nearness', () => {
    const nearest = new Map([['1', ['2', '3']], ['2', []], ['3', []]]);
    expect(groupByNearest(['1', '2', '3'], nearest)).toEqual([]);
  });
  it('groups by shared words when search is unavailable', () => {
    expect(groupByWords(NOTES.slice(0, 4))).toEqual([['1', '2', '3']]);
  });
});

describe('proposals', () => {
  const byId = new Map(NOTES.map(n => [n.id, n]));
  it('words a rule from the oldest note and cites every note', () => {
    const [rule] = buildProposals([['3', '1', '2']], byId, 3);
    expect(rule).toMatchObject({ kind: 'rule', key: 'note-1', rule: 'Store money as integer cents', noteIds: ['1', '2', '3'] });
    expect(ruleLine(rule as never)).toBe('- Store money as integer cents. (from notes #1, #2, #3) <!-- distill:note-1 -->');
  });
  it('proposes nothing for fewer notes than the minimum', () => {
    expect(buildProposals([['1', '2']], byId, 3)).toEqual([]);
  });
  it('prefers the oldest decision over an older bugfix without changing the key', () => {
    const notes = [
      note(1, 'bugfix', 'Cart rounding bug fixed'),
      note(2, 'decision', 'Decision: keep money in integer cents'),
      note(3, 'decision', 'Decision: store prices as whole cents'),
    ];
    expect(buildProposals([['3', '2', '1']], new Map(notes.map(n => [n.id, n])), 3)).toEqual([
      { kind: 'rule', key: 'note-1', rule: 'Keep money in integer cents', noteIds: ['1', '2', '3'] },
    ]);
  });
  it('uses the oldest bugfix when there is no decision', () => {
    const notes = [note(1, 'bugfix', 'Fix: keep money in integer cents'), note(2, 'bugfix', 'Cart rounding bug fixed')];
    expect(buildProposals([['2', '1']], new Map(notes.map(n => [n.id, n])), 2)).toEqual([
      { kind: 'rule', key: 'note-1', rule: 'Keep money in integer cents', noteIds: ['1', '2'] },
    ]);
  });
  it('turns repeated numbered procedures into a skill', () => {
    const steps = '1. Bump the version\n2. Run the release script\n3. Tag the commit';
    const procedure = [10, 11, 12].map(id => note(id, 'change', 'Cut a release', steps));
    const [skill] = buildProposals([['10', '11', '12']], new Map(procedure.map(n => [n.id, n])), 3);
    expect(skill).toMatchObject({ kind: 'skill', name: 'cut-a-release', steps: ['Bump the version', 'Run the release script', 'Tag the commit'] });
  });
  it('ignores a list shorter than three steps', () => {
    expect(extractSteps('1. one\n2. two')).toEqual([]);
  });
});

describe('the marked section', () => {
  const lines = ['- a rule. (from notes #1, #2, #3) <!-- distill:note-1 -->'];
  it('appends a section to a file that has none and keeps the text before it', () => {
    const out = spliceSection('# Mine\nkeep this\n', lines);
    expect(out.startsWith('# Mine\nkeep this\n\n')).toBe(true);
    expect(out).toContain(SECTION_START);
    expect(out).toContain(lines[0]);
  });
  it('adds inside an existing section and leaves everything outside byte for byte', () => {
    const before = `top\n\n${SECTION_START}\n## Project rules from memory\n- old <!-- distill:note-9 -->\n${SECTION_END}\n\nbottom line\n`;
    const out = spliceSection(before, lines);
    expect(out.slice(0, before.indexOf(SECTION_END))).toBe(before.slice(0, before.indexOf(SECTION_END)));
    expect(out.endsWith(`${SECTION_END}\n\nbottom line\n`)).toBe(true);
    expect(out.startsWith('top\n\n')).toBe(true);
    expect(out).toContain('- old <!-- distill:note-9 -->\n- a rule.');
  });
  it('keeps CRLF files CRLF', () => {
    expect(spliceSection('a\r\nb\r\n', lines)).toContain(`${SECTION_START}\r\n`);
  });
  it('refuses damaged markers', () => {
    expect(() => spliceSection(`x\n${SECTION_START}\n`, lines)).toThrow(DistillWriteError);
    expect(() => spliceSection(`${SECTION_END}\n${SECTION_START}\n`, lines)).toThrow(DistillWriteError);
  });
});

describe('writing', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'memindex-distill-')); });
  afterEach(() => removeTree(root, tmpdir()));
  const rule = { kind: 'rule' as const, key: 'note-1', noteIds: ['1', '2', '3'], rule: 'Store money as integer cents' };
  const skill = { kind: 'skill' as const, key: 'note-10', noteIds: ['10', '11', '12'], name: 'cut-a-release', description: 'Cut a release', steps: ['a', 'b', 'c'] };

  it('writes CLAUDE.md, AGENTS.md only when present, and is idempotent', () => {
    writeFileSync(join(root, 'CLAUDE.md'), '# Mine\n');
    const first = applyProposals(root, [rule], ['CLAUDE.md']);
    expect(first.rulesAdded).toEqual(['note-1']);
    const once = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
    const second = applyProposals(root, [rule], ['CLAUDE.md']);
    expect(second.alreadyThere).toEqual(['note-1']);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe(once);
  });
  it('writes no file at all when one target has a damaged section', () => {
    writeFileSync(join(root, 'CLAUDE.md'), '# Mine\n');
    writeFileSync(join(root, 'AGENTS.md'), `x\n${SECTION_START}\n`);
    expect(() => applyProposals(root, [rule], ['CLAUDE.md', 'AGENTS.md'])).toThrow(DistillWriteError);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('# Mine\n');
  });
  it('puts every file back if a later write fails', () => {
    writeFileSync(join(root, 'CLAUDE.md'), '# Mine\n');
    mkdirSync(join(root, '.claude/skills'), { recursive: true });
    writeFileSync(join(root, '.claude/skills/cut-a-release'), 'a file where the folder should go');
    expect(() => applyProposals(root, [rule, skill], ['CLAUDE.md'])).toThrow(DistillWriteError);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('# Mine\n');
  });
  it('writes a skill once and never overwrites it', () => {
    expect(applyProposals(root, [skill], ['CLAUDE.md']).skillsWritten).toEqual(['.claude/skills/cut-a-release/SKILL.md']);
    const file = join(root, '.claude/skills/cut-a-release/SKILL.md');
    writeFileSync(file, 'mine');
    expect(applyProposals(root, [skill], ['CLAUDE.md']).skillsSkipped).toEqual(['.claude/skills/cut-a-release/SKILL.md']);
    expect(readFileSync(file, 'utf8')).toBe('mine');
  });
  it('refuses a skills folder linked outside the repository before writing any rules', () => {
    const repo = join(root, 'repo');
    const outside = join(root, 'repo-other');
    mkdirSync(join(repo, '.claude'), { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, join(repo, '.claude/skills'));
    writeFileSync(join(repo, 'CLAUDE.md'), '# Mine\n');

    expect(() => applyProposals(repo, [rule, skill], ['CLAUDE.md'])).toThrow('outside the repository');
    expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf8')).toBe('# Mine\n');
    expect(existsSync(join(outside, 'cut-a-release'))).toBe(false);
    expect(lstatSync(join(repo, '.claude/skills')).isSymbolicLink()).toBe(true);
  });
  it.each(['CLAUDE.md', 'AGENTS.md', '.claude', '.claude/skills/cut-a-release', '.claude/skills/cut-a-release/SKILL.md'])(
    'refuses an outside destination through %s without changing either side', target => {
      const repo = join(root, 'repo');
      const outside = join(root, 'repo-other');
      const isFile = target.endsWith('.md');
      mkdirSync(dirname(join(repo, target)), { recursive: true });
      mkdirSync(outside);
      writeFileSync(join(outside, 'rules.md'), '# Outside\n');
      const destination = isFile ? join(outside, 'rules.md') : outside;
      symlinkSync(destination, join(repo, target));
      expect(() => applyProposals(repo, [rule, skill], ['CLAUDE.md', ...(target === 'AGENTS.md' ? ['AGENTS.md'] : [])])).toThrow('outside the repository');
      expect(readlinkSync(join(repo, target))).toBe(destination);
      if (target !== 'CLAUDE.md') expect(existsSync(join(repo, 'CLAUDE.md'))).toBe(false);
      expect(readFileSync(join(outside, 'rules.md'), 'utf8')).toBe('# Outside\n');
      expect(existsSync(join(outside, 'skills'))).toBe(false);
      expect(existsSync(join(outside, 'SKILL.md'))).toBe(false);
    },
  );
  it('allows skill folder links inside a repository reached through a link', () => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.claude'), { recursive: true });
    mkdirSync(join(repo, 'shared-skills'));
    symlinkSync('../shared-skills', join(repo, '.claude/skills'));
    symlinkSync(repo, join(root, 'repo-link'));

    expect(applyProposals(join(root, 'repo-link'), [rule, skill], ['CLAUDE.md']).skillsWritten)
      .toEqual(['.claude/skills/cut-a-release/SKILL.md']);
    expect(readFileSync(join(repo, 'shared-skills/cut-a-release/SKILL.md'), 'utf8')).toContain('name: cut-a-release');
    expect(readlinkSync(join(repo, '.claude/skills'))).toBe('../shared-skills');
  });
  it('preserves an instruction link and its target when a later write fails', () => {
    writeFileSync(join(root, 'rules.md'), '# Mine\n');
    symlinkSync('rules.md', join(root, 'CLAUDE.md'));
    const rename = fs.renameSync;
    let contentAtFailure = '';
    const failure = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('SKILL.md')) {
        contentAtFailure = readFileSync(join(root, 'rules.md'), 'utf8');
        throw new Error('Disk write failed');
      }
      return rename(from, to);
    });
    try {
      expect(() => applyProposals(root, [rule, skill], ['CLAUDE.md'])).toThrow('Disk write failed');
      expect(contentAtFailure).toContain('Store money as integer cents');
      expect(readlinkSync(join(root, 'CLAUDE.md'))).toBe('rules.md');
      expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('# Mine\n');
      expect(fs.readdirSync(join(root, '.claude/skills/cut-a-release'))).toEqual([]);
    } finally {
      failure.mockRestore();
    }
  });
});

describe('the command', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'memindex-distill-cmd-')); mkdirSync(root, { recursive: true }); });
  afterEach(() => removeTree(root, tmpdir()));
  const source: DistillSource = {
    label: 'this machine', grouping: 'by test', load: async () => NOTES, group: async () => [['1', '2', '3']],
  };
  const run = async (argv: string[]) => {
    const out: string[] = [];
    await runDistill(parseDistillArgs(argv), source, 'demo', root, line => out.push(line ?? ''));
    return out.join('\n');
  };

  it('writes nothing without --apply, and shows the notes each line came from', async () => {
    const out = await run([]);
    expect(out).toContain('from notes #1, #2, #3');
    expect(out).toContain('Nothing was written');
    expect(() => readFileSync(join(root, 'CLAUDE.md'))).toThrow();
  });
  it('writes only the chosen items', async () => {
    await run(['--apply', '--only', '1']);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toContain('Store money as integer cents');
  });
  it('refuses to guess without a keyboard', async () => {
    await expect(run(['--apply'])).rejects.toThrow('no keyboard');
  });
  it('rejects an item number that does not exist', async () => {
    await expect(run(['--apply', '--only', '4'])).rejects.toThrow('no item 4');
  });
  it('says nothing new on a second run', async () => {
    await run(['--apply', '--yes']);
    expect(await run([])).toContain('already written down');
  });
  it('keeps an AGENTS.md link to CLAUDE.md and tells the user which target was updated', async () => {
    writeFileSync(join(root, 'CLAUDE.md'), '# Mine\n');
    symlinkSync('CLAUDE.md', join(root, 'AGENTS.md'));

    const out = await run(['--apply', '--yes']);

    expect(lstatSync(join(root, 'AGENTS.md')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(root, 'AGENTS.md'))).toBe('CLAUDE.md');
    const content = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
    expect(content.startsWith('# Mine\n')).toBe(true);
    expect(content.match(/<!-- distill:note-1 -->/g)).toHaveLength(1);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe(content);
    expect(out).toContain('Kept AGENTS.md as a symbolic link; updated CLAUDE.md.');
    expect(await run(['--apply', '--yes'])).toContain('already written down');
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe(content);
  });
  it.each(['CLAUDE.md', 'AGENTS.md'])('refuses a broken %s link before creating any files', async target => {
    symlinkSync('missing.md', join(root, target));
    await expect(run(['--apply', '--yes'])).rejects.toThrow(DistillWriteError);
    expect(readlinkSync(join(root, target))).toBe('missing.md');
    expect(existsSync(join(root, 'missing.md'))).toBe(false);
    if (target === 'AGENTS.md') expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
  });
  it('reports the word fallback after hosted search fails', async () => {
    const hosted = serverSource({
      contextObservations: async () => ({ observations: [], context: '' }),
      searchObservations: async () => { throw new Error('search unavailable'); },
    }, 'proj');
    hosted.load = async () => NOTES;
    const out: string[] = [];
    await runDistill(parseDistillArgs([]), hosted, 'demo', root, line => out.push(line ?? ''));
    const summary = out.find(line => line.startsWith('Looked at'));
    expect(summary).toContain('by shared words');
    expect(summary).toContain('search failed');
  });
});

describe('hosting', () => {
  it('reads hosted note kinds and metadata, including numbered procedures, and ignores summaries', async () => {
    const procedure = '1. Check the migration\n2. Back up the database\n3. Apply the migration';
    const rows = [
      { id: 'mem-1', kind: 'bugfix', content: 'Fix totals\n\nDetails\n\nRounding with floats broke totals.', createdAtEpoch: 1,
        metadata: { title: 'Fix totals', narrative: 'Rounding with floats broke totals.' } },
      { id: 'mem-2', kind: 'decision', content: 'Use integer cents\n\nDetails\n\nFloats drifted in invoice totals.', createdAtEpoch: 2,
        metadata: { title: 'Use integer cents', narrative: 'Floats drifted in invoice totals.' } },
      { id: 'mem-3', kind: 'change', content: 'Apply a migration', createdAtEpoch: 3,
        metadata: { title: 'Apply a migration', narrative: procedure } },
      { id: 'mem-4', kind: 'summary', content: 'Session summary', createdAtEpoch: 4,
        metadata: { title: 'Session summary', narrative: procedure } },
      { id: 'mem-5', kind: 'discovery', content: 'One-off finding', createdAtEpoch: 5,
        metadata: { title: 'One-off finding', narrative: 'No decision, fix or procedure here.' } },
    ];
    const source = serverSource({ contextObservations: async () => ({ observations: rows }) } as never, 'proj');
    expect(await source.load()).toEqual([
      { id: 'mem-1', type: 'bugfix', title: 'Fix totals', text: 'Rounding with floats broke totals.', epoch: 1 },
      { id: 'mem-2', type: 'decision', title: 'Use integer cents', text: 'Floats drifted in invoice totals.', epoch: 2 },
      { id: 'mem-3', type: 'change', title: 'Apply a migration', text: procedure, epoch: 3 },
    ]);
  });

  it('reads the newest notes from the server and groups them by meaning with shared wording', async () => {
    const rows = NOTES.map(n => ({ id: `mem-${n.id}`, type: n.type, title: n.title, narrative: n.text, createdAtEpoch: n.epoch }));
    const source = serverSource({
      contextObservations: async () => ({ memories: rows }),
      searchObservations: async () => ({ observations: rows }),
    } as never, 'proj');
    const notes = await source.load();
    expect(notes.map(n => n.id)).toEqual(['mem-1', 'mem-2', 'mem-3', 'mem-4']);
    expect(source.limitNote).toContain('50 newest');
    expect(await source.group(notes, 3)).toEqual([['mem-1', 'mem-2', 'mem-3']]);
    expect(source.grouping.startsWith('grouped by meaning')).toBe(true);
  });

  it('skips summaries and unread notes that search ranks first, so real matches still group', async () => {
    // Seen on hosting 11 Nov 2026: the top results were summaries and older notes outside the 50 read in.
    const rows = NOTES.map(n => ({ id: `mem-${n.id}`, type: n.type, title: n.title, narrative: n.text, createdAtEpoch: n.epoch }));
    const noise = Array.from({ length: 6 }, (_, i) => ({ id: `old-${i}` }));
    const source = serverSource({
      contextObservations: async () => ({ memories: rows }),
      searchObservations: async () => ({ observations: [...noise, ...rows] }),
    } as never, 'proj');
    const notes = await source.load();
    expect(await source.group(notes, 3)).toEqual([['mem-1', 'mem-2', 'mem-3']]);
  });

  it('keeps a differently worded note connected through a shared-wording neighbour', async () => {
    const notes = [
      note(1, 'bugfix', 'Checkout rounding drift', 'money integer cents'),
      note(2, 'decision', 'Keep money integer cents', 'whole units'),
      note(3, 'decision', 'Whole units prevent fractions across subtotal discounts'),
    ];
    expect(shareWording(notes[0], notes[2])).toBe(false);
    const requests: ServerSearchObservationsRequest[] = [];
    const source = serverSource({
      contextObservations: async () => ({ observations: [], context: '' }),
      searchObservations: async input => {
        requests.push(input);
        return { observations: notes.map(n => ({ id: n.id, projectId: 'proj', content: n.title })) };
      },
    }, 'proj');
    expect(await source.group(notes, 2)).toEqual([['1', '2', '3']]);
    expect(requests).toEqual([
      { projectId: 'proj', query: 'Checkout rounding drift money integer cents', limit: 25 },
      { projectId: 'proj', query: 'Keep money integer cents whole units', limit: 25 },
      { projectId: 'proj', query: 'Whole units prevent fractions across subtotal discounts', limit: 25 },
    ]);
    expect(source.grouping).toContain('by meaning');
  });

  it.each(['1', '2', '3'])('falls back for the whole run when search fails for note %s', async failedId => {
    const notes = NOTES.slice(0, 3);
    const source = serverSource({
      contextObservations: async () => ({ observations: [], context: '' }),
      searchObservations: async input => {
        if (input.query.startsWith(notes.find(n => n.id === failedId)!.title)) throw new Error('search unavailable');
        return { observations: [] };
      },
    }, 'proj');
    expect(await source.group(notes, 3)).toEqual([['1', '2', '3']]);
    expect(source.grouping).toContain('by shared words');
    expect(source.grouping).toContain('search failed');
  });

  it('does not use word grouping when search succeeds with no neighbours', async () => {
    const source = serverSource({
      contextObservations: async () => ({ observations: [], context: '' }),
      searchObservations: async () => ({ observations: [] }),
    }, 'proj');
    expect(await source.group(NOTES.slice(0, 3), 3)).toEqual([]);
    expect(source.grouping).toContain('by meaning');
  });
});

describe('the npx-cli entry', () => {
  it('routes the distill command and reports a bad flag without touching memory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'memindex-distill-cli-'));
    try {
      const run = Bun.spawnSync(['bun', 'src/npx-cli/index.ts', 'distill', '--bogus'], {
        env: { ...process.env, MEMINDEX_DATA_DIR: dir, MEMINDEX_WORKER_PORT: '39209' },
      });
      expect(run.exitCode).toBe(1);
      expect(run.stderr.toString()).toContain('Usage: npx memindex distill');
    } finally {
      removeTree(dir, tmpdir());
    }
  });
});

describe('rules worded from a stated decision', () => {
  // The three hosted notes from the 11 Nov 2026 run: all typed as fixes, the decision only in their facts.
  const fixes: DistillNote[] = [
    { id: 'a', type: 'bugfix', title: 'Cart money rounding fix', epoch: 1,
      text: 'The agent edited the cart money code.\nThe stated decision is to keep every money amount in integer cents and format only at display, because float dollars lose cents.' },
    { id: 'b', type: 'bugfix', title: 'Checkout money rounding', epoch: 2, text: 'The session reports a checkout rounding fix.' },
    { id: 'c', type: 'bugfix', title: 'Invoice rounding bug fix', epoch: 3,
      text: 'The stated decision was to keep every money amount in integer cents and format only at display, because float dollars lose cents.' },
  ];

  it('finds the decision a note states', () => {
    expect(statedDecision(fixes[0].text)).toBe('Keep every money amount in integer cents and format only at display, because float dollars lose cents');
    expect(statedDecision('Decision: use one migration per release.')).toBe('Use one migration per release');
    expect(statedDecision('We decided to pin the API version')).toBe('Pin the API version');
    expect(statedDecision('No decision here, only a fix.')).toBe('');
  });

  it('words a fixes-only group from the decision its notes state, keeping the oldest note as the key', () => {
    const [proposal] = buildProposals([['a', 'b', 'c']], new Map(fixes.map(n => [n.id, n])), 3);
    expect(proposal).toMatchObject({ kind: 'rule', key: 'note-a', rule: 'Keep every money amount in integer cents and format only at display, because float dollars lose cents' });
  });

  it('still prefers a decision note title over a stated decision', () => {
    const notes = [...fixes, { id: 'd', type: 'decision', title: 'Decision: money is integer cents', text: '', epoch: 4 }];
    const [proposal] = buildProposals([['a', 'b', 'c', 'd']], new Map(notes.map(n => [n.id, n])), 3);
    expect(proposal).toMatchObject({ key: 'note-a', rule: 'Money is integer cents' });
  });

  it('reads hosted facts into the note text', async () => {
    const rows = [{ id: 'm1', kind: 'bugfix', createdAtEpoch: 1,
      metadata: { title: 'Cart money rounding fix', narrative: 'The agent edited the cart money code.', facts: ['The stated decision is to keep money in cents.'] } }];
    const source = serverSource({ contextObservations: async () => ({ observations: rows }) } as never, 'proj');
    const [loaded] = await source.load();
    expect(loaded.text).toContain('The stated decision is to keep money in cents.');
  });
});
