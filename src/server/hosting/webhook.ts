// SPDX-License-Identifier: Apache-2.0
//
// The LemonSqueezy webhook, as a function from (raw bytes, headers) to
// (status, body). Express wiring is in routes.ts.
//
// Order of checks matters: switch, signature, shape, mode, then act. Nothing
// is read from the body until the signature has passed.

import { randomBytes, createHash } from 'node:crypto';
import { logger } from '../../utils/logger.js';
import {
  HostingBillingConfigError,
  type HostingBillingConfig,
} from './config.js';
import { buildWelcomeEmail, type Mailer } from './mailer.js';
import { deliveryIdOf, isTestMode, LemonWebhookSchema, orderIdOf, variantIdOf, type LemonWebhook } from './payload.js';
import { verifyLemonSignature } from './signature.js';
import type { HostingStore, LifecycleKind } from './store.js';

export interface WebhookDeps {
  readConfig(): HostingBillingConfig;
  store: HostingStore;
  mailer: Mailer;
  now(): Date;
}

export interface WebhookResult {
  status: number;
  body: Record<string, unknown>;
}

const reply = (status: number, body: Record<string, unknown>): WebhookResult => ({ status, body });

/** Same key format as `server api-key create`: cmem_ + 48 hex, only the sha256 is stored. */
export function newHostingApiKey(): { raw: string; hash: string } {
  const raw = `cmem_${randomBytes(24).toString('hex')}`;
  return { raw, hash: createHash('sha256').update(raw).digest('hex') };
}

export async function handleLemonWebhook(
  deps: WebhookDeps,
  input: { rawBody: Buffer; signature: string | undefined },
): Promise<WebhookResult> {
  let config: HostingBillingConfig;
  try {
    config = deps.readConfig();
  } catch (error) {
    if (error instanceof HostingBillingConfigError) {
      logger.error('SYSTEM', 'hosting billing is misconfigured; webhook refused', {}, error);
      return reply(503, { error: 'Hosting billing is misconfigured' });
    }
    throw error;
  }
  if (config.mode === 'off') return reply(404, { error: 'Not found' });

  const verdict = verifyLemonSignature({ secret: config.webhookSecret, signature: input.signature, rawBody: input.rawBody });
  if (!verdict.ok) {
    logger.warn('SYSTEM', 'webhook refused: bad signature', { reason: verdict.reason });
    return reply(401, { error: 'Invalid signature' });
  }

  let payload: LemonWebhook;
  try {
    payload = LemonWebhookSchema.parse(JSON.parse(input.rawBody.toString('utf8')));
  } catch {
    logger.warn('SYSTEM', 'webhook refused: payload is not a LemonSqueezy event we understand');
    return reply(400, { error: 'Unreadable payload' });
  }

  // A test-mode server must never act on a live purchase, and the other way round.
  if (isTestMode(payload) !== (config.mode === 'test')) {
    logger.error('SYSTEM', 'webhook refused: payload mode does not match the server mode', {
      serverMode: config.mode, payloadTestMode: isTestMode(payload),
    });
    return reply(400, { error: 'Payload mode does not match server mode' });
  }

  const event = payload.meta.event_name;
  const variant = variantIdOf(payload);
  if (variant !== null && !config.variantIds.includes(variant)) {
    return reply(200, { outcome: 'ignored', reason: 'not a hosting product' });
  }

  if (event === 'order_created') return purchase(deps, config, payload, variant);

  const kind = lifecycleKind(deps, payload);
  if (!kind) return reply(200, { outcome: 'ignored', reason: `${event} needs no action` });

  const result = await deps.store.applyLifecycle({
    deliveryId: deliveryIdOf(payload),
    eventName: event,
    orderId: orderIdOf(payload),
    subscriptionId: payload.data.type === 'subscriptions' ? payload.data.id : null,
    eventAt: parseDate(payload.data.attributes.updated_at),
    kind,
    endsAt: parseDate(payload.data.attributes.ends_at),
    now: deps.now(),
    retentionDays: config.retentionDays,
  });
  if (result.status === 'duplicate') return reply(200, { outcome: 'duplicate' });
  if (result.status === 'stale') {
    logger.warn('SYSTEM', 'lifecycle event ignored: older than one already applied', { event });
    return reply(200, { outcome: 'stale' });
  }
  if (result.status === 'unknown_account') {
    // The purchase may still be on its way. A non-2xx makes LemonSqueezy try again.
    logger.warn('SYSTEM', 'lifecycle event for an order we have no account for yet', { event });
    return reply(503, { error: 'Unknown account; retry later' });
  }
  logger.info('SYSTEM', 'lifecycle event applied', { event, accountStatus: result.accountStatus });
  return reply(200, { outcome: 'applied', accountStatus: result.accountStatus });
}

async function purchase(
  deps: WebhookDeps,
  config: HostingBillingConfig,
  payload: LemonWebhook,
  variant: string | null,
): Promise<WebhookResult> {
  const attrs = payload.data.attributes;
  if (attrs.status && attrs.status !== 'paid') {
    return reply(200, { outcome: 'ignored', reason: `order is ${attrs.status}, not paid` });
  }
  const email = attrs.user_email?.trim();
  if (!email) {
    logger.error('SYSTEM', 'SUPPORT: a paid order carried no buyer email; nothing was created', { orderId: payload.data.id });
    return reply(200, { outcome: 'no_buyer_email' });
  }
  const key = newHostingApiKey();
  const outcome = await deps.store.provision({
    deliveryId: deliveryIdOf(payload),
    eventName: 'order_created',
    orderId: payload.data.id,
    eventAt: parseDate(attrs.updated_at),
    email,
    variantId: variant,
    testMode: config.mode === 'test',
    keyHash: key.hash,
    deliver: ({ teamId, projectId }) => {
      const mail = buildWelcomeEmail({ key: key.raw, publicUrl: config.publicUrl, teamId, projectId, retentionDays: config.retentionDays });
      return deps.mailer.send({ to: email, ...mail });
    },
  });
  if (outcome.status === 'duplicate') return reply(200, { outcome: 'duplicate' });
  if (outcome.status === 'delivery_failed') {
    // Never log the key. Nothing was kept, so LemonSqueezy's retry starts clean.
    logger.error('SYSTEM', outcome.mail.outcome === 'unconfigured'
      ? 'welcome email not sent: mail is not configured (set MEMINDEX_RESEND_API_KEY and MEMINDEX_MAIL_FROM); nothing was created, the purchase will be retried'
      : 'welcome email not sent; nothing was created, the purchase will be retried',
    { orderId: payload.data.id, reason: outcome.mail.reason });
    return reply(503, { error: 'Welcome email could not be sent; retry later' });
  }
  logger.info('SYSTEM', 'hosting account created and welcome email sent', { orderId: payload.data.id, teamId: outcome.teamId });
  return reply(200, { outcome: 'created' });
}

function lifecycleKind(deps: WebhookDeps, payload: LemonWebhook): LifecycleKind | null {
  switch (payload.meta.event_name) {
    case 'subscription_created':
      return 'link';
    case 'subscription_cancelled': {
      // Cancelled keeps working until the paid period ends (LemonSqueezy's grace
      // period). It only ends now if that date is already past.
      const endsAt = parseDate(payload.data.attributes.ends_at);
      return endsAt && endsAt.getTime() <= deps.now().getTime() ? 'ended' : 'cancelled';
    }
    case 'subscription_resumed':
    case 'subscription_unpaused':
      return 'resumed';
    case 'subscription_expired':
      return 'ended';
    case 'order_refunded':
      // A partial refund is not the end of the service.
      return payload.data.attributes.status === 'refunded' ? 'ended' : null;
    default:
      return null;
  }
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}
