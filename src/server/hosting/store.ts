// SPDX-License-Identifier: Apache-2.0
//
// What the hosting webhook needs from storage. The Postgres implementation is
// in postgres-store.ts; tests also use an in-memory double so the webhook's
// signature, switch and routing logic runs without a database.

import type { MailResult } from './mailer.js';

export interface ProvisionInput {
  deliveryId: string;
  eventName: string;
  orderId: string;
  email: string;
  variantId: string | null;
  testMode: boolean;
  keyHash: string;
  /**
   * Called inside the same transaction, once the team exists, to email the key.
   * If it reports the mail did not go, nothing is kept: a key nobody received
   * is worse than no key, and LemonSqueezy will deliver again.
   */
  deliver(ids: { teamId: string; projectId: string }): Promise<MailResult>;
}

export type ProvisionOutcome =
  | { status: 'created'; teamId: string; projectId: string }
  | { status: 'duplicate' }
  | { status: 'delivery_failed'; mail: Extract<MailResult, { sent: false }> };

export type LifecycleKind = 'link' | 'cancelled' | 'resumed' | 'ended';

export interface LifecycleInput {
  deliveryId: string;
  eventName: string;
  orderId: string;
  subscriptionId: string | null;
  /**
   * The provider's own timestamp (its updated_at) for a SUBSCRIPTION event, so
   * a late older one cannot undo a newer one. Null for order events: a full
   * refund ends the service whatever order it arrives in.
   */
  eventAt: Date | null;
  kind: LifecycleKind;
  endsAt: Date | null;
  now: Date;
  retentionDays: number;
}

export type LifecycleOutcome =
  | { status: 'applied'; accountStatus: string }
  | { status: 'duplicate' }
  /** Older than an event already applied: recorded, ignored. */
  | { status: 'stale' }
  | { status: 'unknown_account' };

export interface HostingStore {
  provision(input: ProvisionInput): Promise<ProvisionOutcome>;
  applyLifecycle(input: LifecycleInput): Promise<LifecycleOutcome>;
  /** Deletes every team whose 30 days are up. Returns the team ids it deleted. */
  sweepDue(now: Date): Promise<string[]>;
  /** Deletes one team's data at once. False if there was no such team. */
  deleteTeamNow(teamId: string, now: Date): Promise<boolean>;
}
