export function isWorkerAutostartDisabled(settings: { MEMINDEX_WORKER_AUTOSTART?: string }): boolean {
  return (settings.MEMINDEX_WORKER_AUTOSTART ?? 'true').trim().toLowerCase() === 'false';
}
