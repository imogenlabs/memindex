import type { SavingsBucket, SavingsReport } from './SavingsReport.js';

export function formatDollars(dollars: number): string {
  if (dollars > 0 && dollars < 0.01) return '<$0.01';
  return `$${dollars.toFixed(2)}`;
}

export function formatTokens(tokens: number): string {
  return Math.round(tokens).toLocaleString('en-US');
}

function row(bucket: SavingsBucket, labelWidth: number): string {
  return `  ${bucket.label.padEnd(labelWidth)}  ${formatTokens(bucket.tokensSaved).padStart(12)}  ${(formatDollars(bucket.dollarsSaved) + (bucket.dollarsSaved > 0 ? ' (est.)' : '')).padStart(16)}`;
}

function table(title: string, buckets: SavingsBucket[]): string[] {
  if (buckets.length === 0) return [];
  const width = Math.max(...buckets.map(bucket => bucket.label.length), title.length);
  return ['', `  ${title.padEnd(width)}  ${'Tokens saved'.padStart(12)}  ${'Dollars saved'.padStart(16)}`, ...buckets.map(bucket => row(bucket, width))];
}

export function formatSavingsText(report: SavingsReport): string {
  const { total } = report;
  const lines = [
    `MemIndex savings, last ${report.days} day${report.days === 1 ? '' : 's'}`,
    '',
    `  Tokens saved:  ${formatTokens(total.tokensSaved)}`,
    `  Dollars saved: about ${formatDollars(total.dollarsSaved)} (estimate)`,
    `  From ${total.observations.toLocaleString('en-US')} notes that recorded their work.`,
  ];
  if (report.unmeasuredObservations > 0) {
    lines.push(`  ${report.unmeasuredObservations.toLocaleString('en-US')} more notes recorded no work tokens, so they are not counted.`);
  }
  lines.push(...table('Day', report.perDay), ...table('Project', report.perProject));
  lines.push('', `How it is worked out: ${report.explanation}`);
  return lines.join('\n');
}
