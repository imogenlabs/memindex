import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { applyProposals, DistillWriteError, ruleLine, SECTION_END, SECTION_START, spliceSection } from '../../src/services/distill/apply.js';
import { groupByNearest, groupByWords, type DistillNote } from '../../src/services/distill/group.js';
import { buildProposals, extractSteps } from '../../src/services/distill/propose.js';
import { runDistill, parseDistillArgs } from '../../src/npx-cli/commands/distill.js';
import type { DistillSource } from '../../src/services/distill/sources.js';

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
  it('groups by shared words for hosting', () => {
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
});

describe('hosting', () => {
  it('reads hosted note kinds and metadata, including numbered procedures, and ignores summaries', async () => {
    const { serverSource } = await import('../../src/services/distill/sources.js');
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

  it('reads the newest notes from the server and groups them by shared words', async () => {
    const { serverSource } = await import('../../src/services/distill/sources.js');
    const rows = NOTES.map(n => ({ id: `mem-${n.id}`, type: n.type, title: n.title, narrative: n.text, createdAtEpoch: n.epoch }));
    const source = serverSource({ contextObservations: async () => ({ memories: rows }) } as never, 'proj');
    const notes = await source.load();
    expect(notes.map(n => n.id)).toEqual(['mem-1', 'mem-2', 'mem-3', 'mem-4']);
    expect(source.limitNote).toContain('50 newest');
    expect(await source.group(notes, 3)).toEqual([['mem-1', 'mem-2', 'mem-3']]);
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
