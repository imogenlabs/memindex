export function getUptimeSeconds(startedAtMs: number, now: () => number = Date.now): number {
  return Math.max(0, Math.floor((now() - startedAtMs) / 1000));
}
