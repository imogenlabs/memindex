import React, { useState } from 'react';
import { API_ENDPOINTS } from '../constants/api';
import { countExportFile, describeExportCounts, exportFileName, type ExportCounts } from '../utils/export-file';

type ExportState =
  | { status: 'idle' }
  | { status: 'working' }
  | { status: 'done'; counts: ExportCounts; fileName: string }
  | { status: 'error'; message: string };

interface ExportButtonProps {
  /** The project chosen in the header, or '' for all projects. */
  project: string;
}

/**
 * Downloads all of the memory on this machine (or the chosen project's) as a
 * MemIndex export file, which `memindex import` reads back anywhere, and says
 * how much it saved.
 */
export function ExportButton({ project }: ExportButtonProps) {
  const [state, setState] = useState<ExportState>({ status: 'idle' });
  const scope = project ? `the ${project} project` : 'all projects';

  async function runExport() {
    setState({ status: 'working' });
    try {
      const url = project ? `${API_ENDPOINTS.EXPORT}?project=${encodeURIComponent(project)}` : API_ENDPOINTS.EXPORT;
      const response = await fetch(url);
      if (!response.ok) {
        let message = '';
        try { message = ((await response.json()) as { error?: string }).error ?? ''; } catch { /* not JSON */ }
        if (!message && response.status === 404) {
          // A MemIndex that keeps its memory on a server serves this page without the route.
          message = 'This page cannot export here. Run npx memindex export instead.';
        }
        throw new Error(message || `MemIndex could not export (HTTP ${response.status}).`);
      }
      const text = await response.text();
      const { counts, complete } = countExportFile(text);
      if (!complete) throw new Error('The export was cut off before it finished, so it was not saved. Try again.');
      const fileName = exportFileName(response.headers.get('Content-Disposition'), 'memindex-export.memindex.jsonl');
      const href = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
      const link = document.createElement('a');
      link.href = href;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      setState({ status: 'done', counts, fileName });
    } catch (error) {
      setState({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }

  return (
    <>
      {state.status === 'done' && (
        <span className="export-status" role="status" title={state.fileName}>
          Exported {describeExportCounts(state.counts)}
        </span>
      )}
      {state.status === 'error' && (
        <span className="export-status export-status--error" role="alert">{state.message}</span>
      )}
      <button
        className="settings-btn export-btn"
        onClick={runExport}
        disabled={state.status === 'working'}
        title={state.status === 'working' ? 'Exporting…' : `Export your memory (${scope})`}
        aria-label={`Export your memory (${scope})`}
        aria-busy={state.status === 'working'}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
      </button>
    </>
  );
}
