import { describe, it, expect } from 'bun:test';
import { logSafeToolSummary } from '../../src/utils/tag-stripping.js';

// Synthetic keys, built at runtime so no literal key sits in the repository.
const GITHUB_KEY = 'ghp_' + 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ';
const OPENAI_KEY = 'sk-' + 'ABCDEFGHIJ1234567890abcdef';
const BEARER = 'abcdef0123456789' + 'abcdef0123456789';

function summary(command: string): string {
  return logSafeToolSummary('Bash', { command });
}

describe('logSafeToolSummary masks every secret next to a removed private span', () => {
  it('masks the copy beside the removed span, not an earlier copy', () => {
    // The first copy is joined to letters on both sides, so no key pattern sees it as a key; the test is
    // about the second copy, which only has a boundary beside the removed span.
    const out = summary(`echo prefix${GITHUB_KEY}suffix ${GITHUB_KEY}<private>hidden</private>tail`);
    expect(out).not.toContain(` ${GITHUB_KEY}`);
    expect(out).not.toContain(`${GITHUB_KEY}tail`);
    expect(out).not.toContain('hidden');
  });

  it('masks a bearer credential whose boundary only exists beside the removed span', () => {
    const out = summary(`echo x<private>hidden</private>Authorization: Bearer ${BEARER}`);
    expect(out).not.toContain(BEARER);
  });

  it('masks a key after a removed span even when an earlier copy sits inside private text', () => {
    const out = summary(`echo h<private>vate>x</private>${OPENAI_KEY} xh<private>z</private>${OPENAI_KEY}`);
    expect(out).not.toContain(OPENAI_KEY);
    expect(out).not.toContain('vate');
  });

  it('masks a key split across a removed span', () => {
    const out = summary(`echo ${GITHUB_KEY.slice(0, 12)}<private>z</private>${GITHUB_KEY.slice(12)} done`);
    expect(out).not.toContain(GITHUB_KEY.slice(12));
  });
});

describe('logSafeToolSummary masks the rest of a credential split by a private span', () => {
  it('masks the tail of a bearer credential whose first half was masked beside the span', () => {
    const out = logSafeToolSummary('Bash', {
      command: 'echo Authorization: Bearer abcdefgh<private>x</private>ijklmnopqrstuvwxyz',
    });
    expect(out).not.toContain('ijklmnop');
    expect(out).not.toContain('abcdefgh');
  });
});

describe('logSafeToolSummary masks a credential split by several private spans', () => {
  it('masks every piece after the first masked one', () => {
    const out = logSafeToolSummary('Bash', {
      command: 'echo Authorization: Bearer abcdefgh<private>x</private>ijkl<private>y</private>mnopqrstuvwxyz',
    });
    expect(out).not.toContain('ijkl');
    expect(out).not.toContain('mnopqrst');
  });
});

describe('logSafeToolSummary masks a key that needs one span as a separator and another joined', () => {
  it('masks a key whose left boundary comes from one span and whose halves join across another', () => {
    const out = logSafeToolSummary('Bash', {
      command: 'echo x<private>a</private>ghp_abcdefghijkl<private>b</private>mnopqrstuvwxyzABCDEFGHIJ',
    });
    expect(out).not.toContain('ghp_abcdefghijkl');
    expect(out).not.toContain('mnopqrstuvwxyz');
  });
});

describe('logSafeToolSummary on text over the redaction size cap', () => {
  it('returns the oversize marker without reading each span', () => {
    const big = 'a'.repeat(1024 * 1024 + 10);
    const out = logSafeToolSummary('Bash', { command: `${big}<private>x</private>${big}` });
    expect(out).toContain("<redacted type='oversize'/>");
    expect(out.length).toBeLessThan(1000);
  });
});
