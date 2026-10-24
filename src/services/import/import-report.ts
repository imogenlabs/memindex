import type { ExistingMemoryImportResult, ImportKindCounts } from './memory-import.js';

export function formatImportReport(result: ExistingMemoryImportResult & { ranIn?: 'worker' | 'cli' | 'server' }): string[] {
  const { dryRun } = result;
  const line = (label: string, counts: ImportKindCounts): string => {
    const parts = [`${counts.found} found`, `${counts.imported} ${dryRun ? 'to add' : 'added'}`, `${counts.alreadyPresent} already here`];
    if (counts.rejected > 0) parts.push(`${counts.rejected} could not be copied`);
    return `  ${label.padEnd(14)}${parts.join(', ')}`;
  };
  const kinds = [result.sessions, result.prompts, result.observations, result.summaries];
  const added = kinds.reduce((sum, counts) => sum + counts.imported, 0);
  const rejected = kinds.reduce((sum, counts) => sum + counts.rejected, 0);
  const sourceLabel = result.sourceKind === 'export-file'
    ? `${result.source} (MemIndex export, format version ${result.sourceVersion})`
    : `${result.source} (database version ${result.sourceVersion})`;

  const lines = [
    '',
    dryRun ? 'Your existing memory (preview, nothing was changed)' : 'Your existing memory',
    `  From:         ${sourceLabel}`,
    line('Sessions:', result.sessions),
    line('Prompts:', result.prompts),
    line('Observations:', result.observations),
    line('Summaries:', result.summaries),
  ];
  if (result.stubSessionsAdded > 0) {
    lines.push(`  ${dryRun ? 'Would also add' : 'Also added'} ${result.stubSessionsAdded} session${result.stubSessionsAdded === 1 ? '' : 's'} to hold memory that was saved without one.`);
  }
  if (rejected > 0) {
    lines.push('', `  ${rejected} could not be copied. ${result.rejectedExamples.length < rejected ? 'The first few' : 'Why'}:`);
    for (const example of result.rejectedExamples) lines.push(`    ${example.kind}: ${example.reason}`);
  }
  lines.push('');
  if (added === 0) {
    if (rejected > 0) {
      lines.push(dryRun
        ? 'Nothing new could be brought in: MemIndex has the rest already, and the rows above cannot be copied.'
        : 'Nothing new was added: MemIndex had the rest already, and the rows above could not be copied.');
    } else {
      lines.push(dryRun ? 'Nothing new to bring in: MemIndex already has all of it.' : 'Nothing new was added: MemIndex already had all of it.');
    }
    return lines;
  }
  if (dryRun) {
    lines.push('Run the same command without --dry-run to bring it in.');
    return lines;
  }
  if (result.backupPath) lines.push(`Your MemIndex memory was backed up first, to ${result.backupPath}`);
  if (result.ranIn === 'server') {
    lines.push('Your memory is on the MemIndex server now. Search on the server finds these notes straight away.');
    return lines;
  }
  lines.push(result.ranIn === 'cli'
    ? 'Search picks it up when MemIndex next starts and indexes it.'
    : 'Search picks it up as it is indexed, in the background over the next few minutes.');
  return lines;
}
