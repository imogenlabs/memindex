import { epochMs } from '../../shared/epoch-ms.js';
import { ACT_R_DECAY, ageDays, isoDay, parseReinforcementDates } from './strength.js';

const MS_PER_DAY = 86_400_000;

const POOL_MULTIPLIER = 5;
const POOL_CAP = 500;

export interface Rankable {
  created_at_epoch: number;
  reinforcement_dates?: string | null;
}

export function poolSize(count: number, alpha: number): number {
  if (!(alpha > 0) || count >= POOL_CAP) return count;
  return Math.min(POOL_CAP, Math.max(count, count * POOL_MULTIPLIER));
}

function recencyWeight(epochMs: number, today: Date): number {
  const age = Math.max(1, Math.floor((today.getTime() - epochMs) / MS_PER_DAY));
  return Math.pow(age, -ACT_R_DECAY);
}

export function blendedScore(item: Rankable, today: Date, alpha: number): number {
  const created = recencyWeight(epochMs(item.created_at_epoch), today);

  const dates = parseReinforcementDates(item.reinforcement_dates);
  const creationDay = isoDay(new Date(epochMs(item.created_at_epoch)));
  let reinforcementSum = 0;
  for (const day of dates) {
    if (day !== creationDay) reinforcementSum += Math.pow(ageDays(day, today), -ACT_R_DECAY);
  }

  return Math.log(1 + created + alpha * reinforcementSum);
}

export function recencyHeadSize(count: number): number {
  return Math.max(1, Math.ceil(count / 4));
}

export function rankByStrength<T extends Rankable>(
  pool: T[],
  count: number,
  alpha: number,
  today: Date = new Date(),
): T[] {
  if (pool.length <= count) return pool;
  if (!(alpha > 0)) return pool.slice(0, count);

  const head = pool.slice(0, Math.min(count, recencyHeadSize(count)));
  const scored = pool
    .slice(head.length)
    .map((item, i) => ({ item, i, score: blendedScore(item, today, alpha) }));
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      epochMs(b.item.created_at_epoch) - epochMs(a.item.created_at_epoch) ||
      a.i - b.i,
  );
  const kept = [...head, ...scored.slice(0, count - head.length).map(s => s.item)];
  return kept.sort((a, b) => epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch));
}
