export function defaultExportFileName(project: string | null | undefined, now: Date = new Date()): string {
  const scope = project?.trim()
    ? project.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'project'
    : 'all';
  return `memindex-export-${scope}-${now.toISOString().slice(0, 10)}.memindex.jsonl`;
}
