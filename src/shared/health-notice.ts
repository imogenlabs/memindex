import {
  readObserverHealth,
  isObserverUnhealthy,
  isObserverQuotaCooldownActive,
  readWorkerStartedAtMs,
  renderObserverHealthWarning,
  renderObserverQuotaCooldownNotice,
} from './observer-health.js';
import { cooldownAppliesToCurrentAccount } from './quota-cooldown.js';
import { readSyncHealth, renderSyncHealthWarning } from './sync-health.js';

/**
 * The plain-text warning for an outage the user would otherwise discover only
 * by missing memories: an unhealthy observer or a quota cooldown, and a paused
 * or long-failing cloud sync. Empty when all is well. The rendered context
 * appends it, and the Codex short list shows it on its own.
 */
export function currentHealthNotice(): string {
  const health = readObserverHealth();
  const cooldown = health?.quotaCooldown;
  let notice: string | null = null;
  if (isObserverUnhealthy(health)) {
    notice = renderObserverHealthWarning(health, Date.now(), readWorkerStartedAtMs());
  } else if (isObserverQuotaCooldownActive(health) && cooldown && cooldownAppliesToCurrentAccount(cooldown)) {
    notice = renderObserverQuotaCooldownNotice(health);
  }
  const syncNotice = renderSyncHealthWarning(readSyncHealth());
  if (syncNotice) {
    notice = notice ? `${notice}\n\n${syncNotice}` : syncNotice;
  }
  return notice ?? '';
}
