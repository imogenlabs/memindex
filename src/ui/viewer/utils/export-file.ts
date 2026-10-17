/**
 * Reading back a MemIndex export file in the viewer: count its rows and check
 * them against the counts its header promises, so a download that was cut
 * off is reported as one instead of being saved as if it were whole.
 */

export interface ExportCounts {
  sessions: number;
  prompts: number;
  observations: number;
  summaries: number;
}

const KIND_TO_COUNT: Record<string, keyof ExportCounts> = {
  session: 'sessions',
  prompt: 'prompts',
  observation: 'observations',
  summary: 'summaries',
};

export function countExportFile(text: string): { counts: ExportCounts; complete: boolean } {
  const counts: ExportCounts = { sessions: 0, prompts: 0, observations: 0, summaries: 0 };
  let promised: Partial<ExportCounts> | null = null;
  let sawHeader = false;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const value = JSON.parse(line) as { kind?: string; counts?: Partial<ExportCounts> };
    if (!sawHeader) {
      sawHeader = true;
      promised = value.counts ?? null;
      continue;
    }
    const key = value.kind ? KIND_TO_COUNT[value.kind] : undefined;
    if (key) counts[key]++;
  }
  const complete = sawHeader && promised !== null
    && (Object.keys(counts) as Array<keyof ExportCounts>).every(key => promised![key] === counts[key]);
  return { counts, complete };
}

/** The file name from a Content-Disposition header, or the fallback. */
export function exportFileName(contentDisposition: string | null, fallback: string): string {
  const match = contentDisposition?.match(/filename="([^"]+)"/);
  return match?.[1] ?? fallback;
}

export function describeExportCounts(counts: ExportCounts): string {
  const part = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  return [
    part(counts.sessions, 'session', 'sessions'),
    part(counts.prompts, 'prompt', 'prompts'),
    part(counts.observations, 'observation', 'observations'),
    part(counts.summaries, 'summary', 'summaries'),
  ].join(', ');
}
