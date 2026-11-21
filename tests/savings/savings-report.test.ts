import { describe, it, expect } from 'bun:test';
import { buildSavingsReport, type SavingsRow } from '../../src/services/savings/SavingsReport.js';
import { calculateTokenEconomics } from '../../src/services/context/TokenCalculator.js';
import { priceForModel } from '../../src/services/savings/model-prices.js';
import { formatDollars, formatSavingsText } from '../../src/services/savings/format.js';
import { parseViewRoute, savingsHash } from '../../src/ui/viewer/utils/sessions.js';

function noonOn(year: number, month: number, day: number): number {
  return new Date(year, month - 1, day, 12, 0, 0).getTime();
}

function row(overrides: Partial<SavingsRow> = {}): SavingsRow {
  return {
    id: 1,
    memory_session_id: 's1',
    type: 'discovery',
    title: 'T'.repeat(40),
    subtitle: null,
    narrative: 'N'.repeat(360),
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    discovery_tokens: 10_000,
    created_at: '2026-11-03T12:00:00.000Z',
    created_at_epoch: noonOn(2026, 11, 3),
    project: 'alpha',
    observed_model: 'claude-sonnet-4-5',
    ...overrides,
  };
}

describe('buildSavingsReport', () => {
  it('uses the same saved-token calculation as the session-start panel', () => {
    const rows = [row(), row({ id: 2, discovery_tokens: 5_000 })];
    const report = buildSavingsReport(rows, 30);
    expect(report.total.tokensSaved).toBe(calculateTokenEconomics(rows).savings);
    expect(report.total.workTokens).toBe(15_000);
  });

  it('splits by day and by project and the parts add up to the total', () => {
    const rows = [
      row({ id: 1 }),
      row({ id: 2, project: 'beta' }),
      row({ id: 3, created_at_epoch: noonOn(2026, 11, 4) }),
    ];
    const report = buildSavingsReport(rows, 30);
    expect(report.perDay.map(d => d.label)).toEqual(['2026-11-04', '2026-11-03']);
    expect(report.perProject.map(p => p.label).sort()).toEqual(['alpha', 'beta']);
    const sum = (list: { tokensSaved: number }[]) => list.reduce((acc, b) => acc + b.tokensSaved, 0);
    expect(sum(report.perDay)).toBe(report.total.tokensSaved);
    expect(sum(report.perProject)).toBe(report.total.tokensSaved);
  });

  it('prices saved tokens at the input rate of the model that did the work', () => {
    const sonnet = buildSavingsReport([row({ observed_model: 'claude-sonnet-4-5' })], 30);
    const opus = buildSavingsReport([row({ observed_model: 'claude-opus-5-5' })], 30);
    expect(opus.total.dollarsSaved / sonnet.total.dollarsSaved).toBeCloseTo(5, 5);
    expect(sonnet.total.dollarsSaved).toBeCloseTo((sonnet.total.tokensSaved * 3) / 1_000_000, 8);
    expect(sonnet.isEstimate).toBe(true);
    expect(sonnet.explanation).not.toContain('price is not known');
  });

  it('falls back to the default price and says so when the model is unknown', () => {
    const report = buildSavingsReport([row({ observed_model: null })], 30);
    expect(report.isEstimate).toBe(true);
    expect(report.explanation).toContain('Claude Sonnet');
    expect(priceForModel('some-local-model').known).toBe(false);
  });

  it('prices by exact model version, never by family alone', () => {
    expect(priceForModel('claude-opus-5-5-20260101')).toEqual({ inputPerMillion: 15, known: true });
    expect(priceForModel('anthropic/claude-opus-5.5').inputPerMillion).toBe(15);
    expect(priceForModel('claude-opus-4-5').known).toBe(false);
    expect(priceForModel('claude-sonnet-4-50').known).toBe(false);
  });

  it('counts notes with no recorded work separately instead of showing them as zero savings', () => {
    const report = buildSavingsReport([row(), row({ id: 2, discovery_tokens: 0 }), row({ id: 3, discovery_tokens: null })], 30);
    expect(report.unmeasuredObservations).toBe(2);
    expect(report.total.observations).toBe(1);
  });

  it('handles an empty database', () => {
    const report = buildSavingsReport([], 7);
    expect(report.total.tokensSaved).toBe(0);
    expect(report.isEstimate).toBe(true);
    expect(report.perDay).toEqual([]);
  });
});

describe('savings text and route', () => {
  it('prints the totals, both tables and the explanation', () => {
    const text = formatSavingsText(buildSavingsReport([row()], 30));
    expect(text).toContain('Estimated tokens saved:');
    expect(text).toContain('2026-11-03');
    expect(text).toContain('alpha');
    expect(text).toContain('How it is worked out:');
    expect(text).toContain('MemIndex estimated savings');
    expect(text).toContain('Tokens saved (estimate)');
    expect(text).toContain('Dollars saved (estimate)');
    expect(text).toContain('Estimated savings assume that reading each note replaces repeating the work recorded for it.');
    expect(text).toContain('capture, summarizing, retrieval, and injected context');
    expect(text).not.toContain('what you saved');
  });

  it('shows tiny amounts honestly', () => {
    expect(formatDollars(0.004)).toBe('<$0.01');
    expect(formatDollars(12.345)).toBe('$12.35');
  });

  it('opens the savings tab from its link', () => {
    expect(parseViewRoute(savingsHash())).toEqual({ view: 'savings' });
  });
});
