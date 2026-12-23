/** Credential-free subset of src/shared/viewer-sync-status.ts used by both browser bundles. */
export interface SyncStatusForDisplay {
  configured: boolean;
  state: 'unconfigured' | 'unknown' | 'current' | 'catching-up' | 'paused' | 'offline' | 'partial' | 'stale';
  mode: 'polling' | 'realtime' | 'disabled';
  checkedAt: number | null;
  observedAt: number;
  message: string;
  download: { lastSuccessAt: number | null } | null;
  projection: { remaining: string | null; epoch?: string | null; headSeq?: string | null; projectedSeq?: string | null };
  completeness: { pushQuarantine: number; pullQuarantine: number; excludedNative: number | null; scope: 'eligible' | 'local-history-excluded' | 'unknown' };
}

export interface SyncPresentation {
  state: SyncStatusForDisplay['state'];
  label: string;
  detail: string;
  tone: 'neutral' | 'positive' | 'warning';
  isCurrent: boolean;
}

export const SYNC_EVIDENCE_STALE_MS = 60_000;

export function isSyncStatus(value: unknown): value is SyncStatusForDisplay {
  const status = value as SyncStatusForDisplay | null;
  return !!status && typeof status.configured === 'boolean'
    && ['unconfigured', 'unknown', 'current', 'catching-up', 'paused', 'offline', 'partial', 'stale'].includes(status.state)
    && ['polling', 'realtime', 'disabled'].includes(status.mode)
    && Number.isFinite(status.observedAt) && typeof status.message === 'string'
    && (status.checkedAt === null || Number.isFinite(status.checkedAt))
    && !!status.projection && (status.projection.remaining === null || /^(0|[1-9]\d*)$/.test(status.projection.remaining))
    && !!status.completeness && Number.isSafeInteger(status.completeness.pushQuarantine) && status.completeness.pushQuarantine >= 0
    && Number.isSafeInteger(status.completeness.pullQuarantine) && status.completeness.pullQuarantine >= 0
    && ['eligible', 'local-history-excluded', 'unknown'].includes(status.completeness.scope)
    && (status.download === null || (typeof status.download === 'object'
      && (status.download.lastSuccessAt === null || Number.isFinite(status.download.lastSuccessAt))));
}

/** The hosted reader checks publication against the shared head; it has no device download lane.
 * Require coherent cursor evidence rather than treating a connected feed or a missing download as proof.
 */
function hostedPublicationConfirmed(status: SyncStatusForDisplay): boolean {
  const { epoch, headSeq, projectedSeq, remaining } = status.projection;
  const decimal = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value);
  if (typeof epoch !== 'string' || !epoch || !decimal(headSeq) || !decimal(remaining)
    || (projectedSeq !== null && !decimal(projectedSeq))) return false;
  const head = BigInt(headSeq);
  const applied = projectedSeq === null ? 0n : BigInt(projectedSeq);
  if (applied > head || head - applied !== BigInt(remaining)) return false;
  // The source cursor can be at head while the hosted board is still being rebuilt.
  if (status.state === 'catching-up' && applied < head) return true;
  return projectedSeq !== null && head > 0n && applied === head;
}

/** Age uses server-relative evidence at receipt plus a browser monotonic clock, never browser wall time. */
export function presentSync(status: SyncStatusForDisplay | null, receivedAt: number | null, now: number, where: 'local' | 'cloud' = 'local'): SyncPresentation {
  if (!status) return { state: 'unknown', label: 'Cloud freshness unknown', detail: 'This worker has not reported synchronization freshness.', tone: 'neutral', isCurrent: false };
  if (!status.configured) return { state: 'unconfigured', label: 'Cloud sync off', detail: status.message, tone: 'neutral', isCurrent: false };
  const checked = status.checkedAt;
  const pulled = status.download?.lastSuccessAt ?? null;
  // A fresh authoritative head equal to the applied cursor proves quiet data is current;
  // the previous HTTP pull may be old when realtime is connected and no writes arrived.
  const confirmed = where === 'cloud' && status.download === null
    ? hostedPublicationConfirmed(status)
    : pulled !== null && pulled <= status.observedAt;
  const at = checked === null || !confirmed ? null : checked;
  const ageAtReceipt = at === null ? null : status.observedAt - at;
  const elapsed = receivedAt === null ? null : now - receivedAt;
  let state = status.state;
  if (['current', 'partial', 'catching-up'].includes(state)) {
    if (ageAtReceipt === null || elapsed === null || ageAtReceipt < 0 || elapsed < 0 || !Number.isFinite(ageAtReceipt + elapsed)) state = 'unknown';
    else if (ageAtReceipt + elapsed > SYNC_EVIDENCE_STALE_MS) state = 'stale';
  }
  const labels: Record<SyncStatusForDisplay['state'], string> = {
    unconfigured: 'Cloud sync off', unknown: 'Cloud freshness unknown', current: 'Cloud data current',
    'catching-up': 'Cloud catching up', paused: 'Cloud sync paused', offline: 'Cloud sync unavailable',
    partial: 'Cloud sync incomplete', stale: 'Cloud freshness stale',
  };
  const limitedHistory = state === 'partial' && status.completeness.scope === 'local-history-excluded'
    && status.completeness.pushQuarantine === 0 && status.completeness.pullQuarantine === 0;
  let detail = state !== status.state
    ? state === 'stale' ? 'The last confirmed cloud check is old; the live connection does not prove the replica is current.' : 'Cloud freshness has not been confirmed.'
    : status.message;
  detail += status.mode === 'realtime' ? ' Mode: realtime with HTTP recovery.' : status.mode === 'polling' ? ' Mode: HTTP polling.' : '';
  // Zero source changes does not describe unfinished hosted publication work.
  const hostedSameHead = where === 'cloud' && status.download === null && status.projection.remaining === '0';
  if (state === 'catching-up' && !hostedSameHead && status.projection.remaining !== null) detail += ` Changes remaining: ${status.projection.remaining}.`;
  return { state, label: limitedHistory ? 'Limited sync scope' : labels[state], detail,
    tone: state === 'current' ? 'positive' : limitedHistory || state === 'unknown' ? 'neutral' : 'warning', isCurrent: state === 'current' };
}
