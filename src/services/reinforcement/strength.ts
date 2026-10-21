const MS_PER_DAY = 86_400_000;

export const ACT_R_DECAY = 0.5;

export const MAX_REINFORCEMENT_HISTORY = 10;

export function ageDays(dateISO: string, today: Date): number {
  const then = Date.parse(dateISO);
  if (Number.isNaN(then)) return 1;
  const diff = Math.floor((today.getTime() - then) / MS_PER_DAY);
  return diff < 1 ? 1 : diff;
}

export function parseReinforcementDates(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((d): d is string => typeof d === 'string' && d.length > 0);
  } catch {
    return [];
  }
}

export function isoDay(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function appendReinforcement(
  dates: string[],
  today: Date = new Date(),
  maxHistory: number = MAX_REINFORCEMENT_HISTORY,
): string[] {
  const day = isoDay(today);
  if (dates.includes(day)) return dates;
  const next = [...dates, day];
  return next.length > maxHistory ? next.slice(next.length - maxHistory) : next;
}
