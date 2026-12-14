import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';

export type RateLimitWindow =
  | 'five_hour'
  | 'seven_day'
  | 'seven_day_opus'
  | 'seven_day_sonnet'
  | 'seven_day_overage_included'
  | 'overage';

export interface RateLimitInfo {
  status?: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  rateLimitType?: RateLimitWindow;
  utilization?: number;
  overageStatus?: 'allowed' | 'allowed_warning' | 'rejected';
  overageResetsAt?: number;
  isUsingOverage?: boolean;
  surpassedThreshold?: number;
  unifiedWindows?: Partial<Record<RateLimitWindow, UnifiedWindowSnapshot>>;
}

export interface UnifiedWindowSnapshot {
  utilization?: number;
  resetsAt?: number;
}

const UNIFIED_WINDOWS: readonly RateLimitWindow[] = ['five_hour', 'seven_day'];

export interface RateLimitEntry extends RateLimitInfo {
  observedAt: number;
  profile?: string;
  /** Non-reversible identity of the .env credential this snapshot came from. */
  credentialKey?: string;
}

export interface RateLimitHealthEntry extends RateLimitEntry {
  expired?: true;
}

export type RateLimitBucketKey = RateLimitWindow | 'default';

export class RateLimitStore {
  private entries = new Map<RateLimitBucketKey, RateLimitEntry>();
  private rejections = new Map<RateLimitBucketKey, RateLimitInfo>();
  private writeOrder = new Map<RateLimitBucketKey, number>();
  private writeCount = 0;

  set(info: Omit<RateLimitEntry, 'observedAt'> | undefined | null): boolean {
    if (!info || typeof info !== 'object') return false;
    const { unifiedWindows, ...reported } = info;
    const key: RateLimitBucketKey = info.rateLimitType ?? 'default';
    const previousRejection = this.rejections.get(key);
    const observedAt = Date.now();
    const writeSeq = ++this.writeCount;
    const { windows: unified, malformed: malformedWindows } = readUnifiedWindows(unifiedWindows);

    for (const [window, snapshot] of unified) {
      if (window === key || malformedWindows.has(window)) continue;
      const cachedWindow = this.entries.get(window);
      const previousWindow = cachedWindow && !isOtherProfile(cachedWindow, info.profile, info.credentialKey)
        ? cachedWindow
        : undefined;
      const carriedResetsAt = isResetPending(previousWindow?.resetsAt, observedAt)
        ? previousWindow?.resetsAt
        : undefined;
      const resetsAt = snapshot.resetsAt ?? carriedResetsAt;
      const repeatsRejectedReset =
        snapshot.utilization === undefined &&
        previousWindow?.status === 'rejected' &&
        sameResetTime(resetsAt, previousWindow.resetsAt) &&
        isResetPending(resetsAt, observedAt);
      this.entries.set(window, {
        rateLimitType: window,
        ...snapshot,
        resetsAt,
        ...(repeatsRejectedReset ? { status: 'rejected' as const } : {}),
        ...(info.profile !== undefined ? { profile: info.profile } : {}),
        ...(info.credentialKey !== undefined ? { credentialKey: info.credentialKey } : {}),
        observedAt,
      });
      this.writeOrder.set(window, writeSeq);
      const rejectedWindow = this.rejections.get(window);
      if (
        rejectedWindow &&
        snapshot.resetsAt !== undefined &&
        !sameResetTime(snapshot.resetsAt, rejectedWindow.resetsAt)
      ) {
        this.rejections.delete(window);
      }
    }

    const own = info.rateLimitType ? unified.get(info.rateLimitType) : undefined;
    const merged: RateLimitEntry = {
      ...reported,
      utilization: info.utilization ?? own?.utilization,
      resetsAt: normalizeResetTimeMs(info.resetsAt) ?? own?.resetsAt,
      overageResetsAt: normalizeResetTimeMs(info.overageResetsAt),
      observedAt,
    };
    this.entries.set(key, merged);
    this.writeOrder.set(key, writeSeq);
    const newRejection = isNewRejection(previousRejection, merged);
    if (merged.status === 'rejected') {
      this.rejections.set(key, merged);
    } else if (
      info.status !== undefined ||
      (previousRejection &&
        merged.resetsAt !== undefined &&
        !sameResetTime(merged.resetsAt, previousRejection.resetsAt))
    ) {
      this.rejections.delete(key);
    }
    return newRejection;
  }

  writtenBefore(earlier: RateLimitBucketKey, later: RateLimitBucketKey): boolean {
    const earlierSeq = this.writeOrder.get(earlier);
    const laterSeq = this.writeOrder.get(later);
    return earlierSeq !== undefined && laterSeq !== undefined && earlierSeq < laterSeq;
  }

  get(type: RateLimitWindow | undefined): RateLimitEntry | undefined {
    if (!type) return this.entries.get('default');
    return this.entries.get(type);
  }

  getMostRecentByWindow(now: number = Date.now()): {
    five_hour?: RateLimitHealthEntry;
    seven_day?: RateLimitHealthEntry;
    seven_day_opus?: RateLimitHealthEntry;
    seven_day_sonnet?: RateLimitHealthEntry;
    seven_day_overage_included?: RateLimitHealthEntry;
    overage?: RateLimitHealthEntry;
  } {
    const view = (window: RateLimitWindow): RateLimitHealthEntry | undefined => {
      const entry = this.entries.get(window);
      if (!entry) return undefined;
      const resetsAtMs = normalizeResetTimeMs(entry.resetsAt);
      return resetsAtMs !== undefined && resetsAtMs <= now ? { ...entry, expired: true } : entry;
    };
    return {
      five_hour: view('five_hour'),
      seven_day: view('seven_day'),
      seven_day_opus: view('seven_day_opus'),
      seven_day_sonnet: view('seven_day_sonnet'),
      seven_day_overage_included: view('seven_day_overage_included'),
      overage: view('overage'),
    };
  }

  get size(): number {
    return this.entries.size;
  }

  restoreForTesting(key: RateLimitBucketKey, entry: RateLimitEntry | undefined): void {
    this.rejections.delete(key);
    this.writeOrder.delete(key);
    if (entry) {
      this.entries.set(key, entry);
      if (entry.status === 'rejected') this.rejections.set(key, entry);
    } else {
      this.entries.delete(key);
    }
  }
}

function sameResetTime(left: number | undefined, right: number | undefined): boolean {
  return normalizeResetTimeMs(left) === normalizeResetTimeMs(right);
}

function isResetPending(resetsAt: number | undefined, now: number): boolean {
  const resetsAtMs = normalizeResetTimeMs(resetsAt);
  return resetsAtMs !== undefined && resetsAtMs > now;
}

function readUnifiedWindows(raw: unknown): { windows: Map<RateLimitWindow, UnifiedWindowSnapshot>; malformed: Set<RateLimitWindow> } {
  const windows = new Map<RateLimitWindow, UnifiedWindowSnapshot>();
  const malformed = new Set<RateLimitWindow>();
  if (!raw || typeof raw !== 'object') return { windows, malformed };
  for (const window of UNIFIED_WINDOWS) {
    const entry = (raw as Record<string, unknown>)[window];
    if (!entry || typeof entry !== 'object') continue;
    const { utilization, resetsAt } = entry as Record<string, unknown>;
    if (!isAbsentOrFiniteNumber(utilization) || !isAbsentOrFiniteNumber(resetsAt)) malformed.add(window);
    const snapshot: UnifiedWindowSnapshot = {};
    if (isFiniteNumber(utilization)) snapshot.utilization = utilization;
    if (isFiniteNumber(resetsAt)) snapshot.resetsAt = normalizeResetTimeMs(resetsAt);
    if (snapshot.utilization !== undefined || snapshot.resetsAt !== undefined) windows.set(window, snapshot);
  }
  return { windows, malformed };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isAbsentOrFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value);
}

export const globalRateLimitStore = new RateLimitStore();

export function extractRateLimitInfo(message: unknown): RateLimitInfo | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const m = message as { type?: unknown; subtype?: unknown; rate_limit_info?: unknown };
  const isRateLimitMessage =
    m.type === 'rate_limit_event' || (m.type === 'system' && m.subtype === 'rate_limit');
  if (!isRateLimitMessage) return undefined;
  const info = m.rate_limit_info;
  if (!info || typeof info !== 'object') return undefined;
  return info as RateLimitInfo;
}

export function isNewRejection(
  previous: RateLimitInfo | undefined,
  next: RateLimitInfo,
): boolean {
  if (next.status !== 'rejected') return false;
  if (!previous || previous.status !== 'rejected') return true;
  return previous.resetsAt !== next.resetsAt;
}

export function minutesUntilReset(resetsAt: number | undefined, now: number = Date.now()): number | undefined {
  const resetsAtMs = normalizeResetTimeMs(resetsAt);
  if (resetsAtMs === undefined) return undefined;
  return Math.max(0, Math.round((resetsAtMs - now) / 60_000));
}

function normalizeResetTimeMs(resetsAt: number | undefined): number | undefined {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return undefined;
  return resetsAt < 1e12 ? resetsAt * 1000 : resetsAt;
}

export function buildUsageLimitHitProps(
  info: RateLimitInfo,
  now: number = Date.now(),
): Record<string, unknown> {
  return {
    limit_window: info.rateLimitType ?? 'unknown',
    overage_status: info.overageStatus ?? 'unknown',
    is_using_overage: info.isUsingOverage === true,
    resets_in_minutes: minutesUntilReset(info.resetsAt, now),
  };
}

const UTILIZATION_THRESHOLD_SETTINGS: Partial<Record<RateLimitWindow, keyof SettingsDefaults>> = {
  five_hour: 'MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR',
  seven_day_opus: 'MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS',
  seven_day_sonnet: 'MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET',
  seven_day: 'MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY',
  overage: 'MEMINDEX_QUOTA_THRESHOLD_OVERAGE',
};

const warnedInvalidThresholdKeys = new Set<keyof SettingsDefaults>();

function utilizationThreshold(window: RateLimitWindow, settings: SettingsDefaults): number | undefined {
  const key = UTILIZATION_THRESHOLD_SETTINGS[window];
  if (!key) return undefined;
  const fallback = Number(SettingsDefaultsManager.getAllDefaults()[key]);
  const configured: unknown = settings[key];
  const raw = configured == null ? '' : String(configured).trim();
  if (raw === '') return fallback;
  const threshold = Number(raw);
  if (threshold >= 0 && threshold <= 1) return threshold;
  if (!warnedInvalidThresholdKeys.has(key)) {
    warnedInvalidThresholdKeys.add(key);
    logger.warn('CONFIG', `${key} must be a fraction from 0 to 1 (0.93 = 93%); using the default instead`, {
      value: raw,
      default: fallback,
    });
  }
  return fallback;
}

const RESET_GRACE_MS = 15 * 60 * 1000;
const RESET_GRACE_UTILIZATION_FLOOR = 0.85;

export interface QuotaPause {
  kind: 'quota_guard' | 'quota_exhausted';
  message: string;
}

export type QuotaDecision =
  | { abort: false; reason?: undefined; window?: undefined; pause?: undefined }
  | { abort: true; reason: string; window: RateLimitWindow; pause: QuotaPause };

const WINDOW_LABELS: Record<RateLimitWindow, string> = {
  five_hour: 'five-hour',
  seven_day: 'weekly',
  seven_day_opus: 'weekly Opus',
  seven_day_sonnet: 'weekly Sonnet',
  seven_day_overage_included: 'weekly overage-included',
  overage: 'extra-usage',
};

const GUARDED_WINDOWS: readonly RateLimitWindow[] = [
  'five_hour',
  'seven_day_opus',
  'seven_day_sonnet',
  'seven_day',
  'seven_day_overage_included',
  'overage',
];

export interface QuotaGuardOptions {
  /** Only the current SDK event can confirm that this request may spend extra usage. */
  currentEvent?: RateLimitInfo;
}

function permitsExtraUsage(event: RateLimitInfo | undefined): boolean {
  if (!event || event.overageStatus === 'rejected') return false;
  const paidWindowStatus = event.rateLimitType === 'overage' ? event.status : undefined;
  if (paidWindowStatus === 'rejected') return false;
  const status = event.overageStatus ?? paidWindowStatus;
  return status === 'allowed' || status === 'allowed_warning' || event.isUsingOverage === true;
}

export function shouldAbortForQuota(
  authMethod: string,
  store: RateLimitStore,
  now: number = Date.now(),
  profile?: string,
  credentialKey?: string,
  options: QuotaGuardOptions = {},
): QuotaDecision {
  if (isApiKeyAuth(authMethod)) {
    return { abort: false };
  }

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const liveEntry = (window: RateLimitWindow): RateLimitEntry | undefined => {
    const entry = store.get(window);
    if (!entry || isOtherProfile(entry, profile, credentialKey)) return undefined;
    const resetsAtMs = normalizeResetTimeMs(entry.resetsAt);
    return resetsAtMs !== undefined && resetsAtMs <= now ? undefined : entry;
  };

  // When Claude can bill extra usage, the included windows may all be full
  // on a payable request. The paid window still has its own limit and reserve.
  const allowExtraUsage =
    settings.MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE === 'true' && permitsExtraUsage(options.currentEvent);
  const windows: readonly RateLimitWindow[] = allowExtraUsage ? ['overage'] : GUARDED_WINDOWS;
  const currentBucket: RateLimitBucketKey = options.currentEvent?.rateLimitType ?? 'default';
  const overageRefusalSuperseded =
    allowExtraUsage && currentBucket !== 'overage' && store.writtenBefore('overage', currentBucket);
  for (const window of windows) {
    if (window === 'overage' && overageRefusalSuperseded) continue;
    const entry = liveEntry(window);
    const rejection = entry && providerRejection(window, entry);
    if (rejection) return rejection;
  }
  for (const window of windows) {
    const entry = liveEntry(window);
    const guard =
      entry &&
      localGuard(window, entry, utilizationThreshold(window, settings), now, options.currentEvent?.isUsingOverage);
    if (guard) return guard;
  }

  return { abort: false };
}

function providerRejection(window: RateLimitWindow, entry: RateLimitEntry): QuotaDecision | undefined {
  const isRejected =
    entry.status === 'rejected' ||
    (window === 'overage' && entry.overageStatus === 'rejected');
  if (!isRejected) return undefined;
  return {
    abort: true,
    window,
    reason: `quota:${window} rejected by provider`,
    pause: {
      kind: 'quota_exhausted',
      message: `Claude rejected the request because its ${WINDOW_LABELS[window]} usage allowance is exhausted.`,
    },
  };
}

function localGuard(
  window: RateLimitWindow,
  entry: RateLimitEntry,
  threshold: number | undefined,
  now: number,
  currentIsUsingOverage?: boolean,
): QuotaDecision | undefined {
  const util = entry.utilization;
  const appliesUtilizationThreshold =
    window !== 'overage' || (currentIsUsingOverage ?? entry.isUsingOverage) !== false;

  if (appliesUtilizationThreshold && threshold !== undefined && typeof util === 'number' && util >= threshold) {
    return {
      abort: true,
      window,
      reason: `quota:${window} utilization ${(util * 100).toFixed(1)}% >= ${(threshold * 100).toFixed(0)}%`,
      pause: {
        kind: 'quota_guard',
        message: `Memory capture paused: ${WINDOW_LABELS[window]} Claude usage is ${(util * 100).toFixed(1)}%, at or above the ${(threshold * 100).toFixed(0)}% pause threshold. This reserves allowance for interactive work.`,
      },
    };
  }

  const resetsAtMs = normalizeResetTimeMs(entry.resetsAt);
  if (
    window === 'five_hour' &&
    resetsAtMs !== undefined &&
    typeof util === 'number' &&
    util >= RESET_GRACE_UTILIZATION_FLOOR
  ) {
    const msUntilReset = resetsAtMs - now;
    if (msUntilReset > 0 && msUntilReset <= RESET_GRACE_MS) {
      const minutes = Math.round(msUntilReset / 60000);
      return {
        abort: true,
        window,
        reason: `quota:${window} resets in ${minutes}m (grace buffer ${RESET_GRACE_MS / 60000}m, util ${(util * 100).toFixed(1)}%)`,
        pause: {
          kind: 'quota_guard',
          message: `Memory capture paused: five-hour Claude usage is ${(util * 100).toFixed(1)}% and resets in ${minutes} minutes, within the ${RESET_GRACE_MS / 60000}-minute reserve buffer.`,
        },
      };
    }
  }
  return undefined;
}

export function explainQuotaAbort(
  reason: string | null | undefined,
  store: RateLimitStore,
  now: number = Date.now(),
  profile?: string,
  credentialKey?: string,
): QuotaPause | undefined {
  const detail = (reason ?? '').split(':')[1];
  const window = GUARDED_WINDOWS.find(candidate => candidate === detail);
  if (!window) return undefined;
  const entry = store.get(window);
  if (!entry || isOtherProfile(entry, profile, credentialKey)) return undefined;
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const decision =
    providerRejection(window, entry) ?? localGuard(window, entry, utilizationThreshold(window, settings), now);
  return decision?.pause;
}

function isOtherProfile(entry: RateLimitEntry, profile: string | undefined, credentialKey?: string): boolean {
  return (profile !== undefined && entry.profile !== undefined && entry.profile !== profile)
    || (credentialKey !== undefined && entry.credentialKey !== undefined && entry.credentialKey !== credentialKey);
}

export function isApiKeyAuth(authMethod: string): boolean {
  if (!authMethod) return false;
  const normalized = authMethod.toLowerCase();
  return normalized.startsWith('api key') || normalized === 'api_key';
}
