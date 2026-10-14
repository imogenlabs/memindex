// SPDX-License-Identifier: Apache-2.0
//
// AMEM-14: the one place that decides whether paid hosting is switched on.
//
// It is OFF unless MEMINDEX_HOSTING_BILLING=test. "live" is refused unless
// MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED=yes is ALSO set, so selling real
// subscriptions cannot be turned on by one typo. Anything else is an error,
// not "off": a misspelt switch must not look like a working one.

export type HostingBillingMode = 'off' | 'test' | 'live';

export interface HostingBillingConfig {
  mode: HostingBillingMode;
  webhookSecret: string;
  /** LemonSqueezy variant ids this server sells. Empty only when mode is off. */
  variantIds: string[];
  publicUrl: string;
  /** Days a cancelled team's data is kept before the sweep deletes it. */
  retentionDays: number;
}

export class HostingBillingConfigError extends Error {}

export const DEFAULT_RETENTION_DAYS = 30;

export function readHostingBillingConfig(env: NodeJS.ProcessEnv = process.env): HostingBillingConfig {
  const raw = (env.MEMINDEX_HOSTING_BILLING ?? '').trim();
  if (raw === '' || raw === 'off') {
    return { mode: 'off', webhookSecret: '', variantIds: [], publicUrl: '', retentionDays: DEFAULT_RETENTION_DAYS };
  }
  if (raw !== 'test' && raw !== 'live') {
    throw new HostingBillingConfigError(
      `MEMINDEX_HOSTING_BILLING must be "test" or unset; got "${raw}"`,
    );
  }
  if (raw === 'live' && (env.MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED ?? '').trim() !== 'yes') {
    throw new HostingBillingConfigError(
      'MEMINDEX_HOSTING_BILLING=live is refused: set MEMINDEX_HOSTING_BILLING_LIVE_CONFIRMED=yes only when the owner has said selling is on',
    );
  }
  const webhookSecret = (env.MEMINDEX_LEMONSQUEEZY_WEBHOOK_SECRET ?? '').trim();
  if (!webhookSecret) {
    throw new HostingBillingConfigError(
      'hosting billing is on but MEMINDEX_LEMONSQUEEZY_WEBHOOK_SECRET is not set',
    );
  }
  const variantIds = (env.MEMINDEX_LEMONSQUEEZY_VARIANT_IDS ?? '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
  if (variantIds.length === 0) {
    throw new HostingBillingConfigError(
      'hosting billing is on but MEMINDEX_LEMONSQUEEZY_VARIANT_IDS (comma separated) is not set',
    );
  }
  const publicUrl = (env.MEMINDEX_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (!publicUrl) {
    throw new HostingBillingConfigError(
      'hosting billing is on but MEMINDEX_PUBLIC_URL is not set; the welcome email would carry the wrong address',
    );
  }
  const retention = Number(env.MEMINDEX_HOSTING_RETENTION_DAYS ?? DEFAULT_RETENTION_DAYS);
  return {
    mode: raw,
    webhookSecret,
    variantIds,
    publicUrl,
    retentionDays: Number.isInteger(retention) && retention >= 0 ? retention : DEFAULT_RETENTION_DAYS,
  };
}
