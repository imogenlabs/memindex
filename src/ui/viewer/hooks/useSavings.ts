import { useEffect, useState } from 'react';
import type { SavingsReport } from '../types';
import { API_ENDPOINTS } from '../constants/api';

export function useSavings(project: string, days: number) {
  const [report, setReport] = useState<SavingsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setReport(null);
    setError(null);
    const params = new URLSearchParams({ days: String(days) });
    if (project) params.set('project', project);
    fetch(`${API_ENDPOINTS.SAVINGS}?${params}`, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<SavingsReport>;
      })
      .then(setReport)
      .catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      });
    return () => controller.abort();
  }, [project, days]);

  return { report, error };
}
