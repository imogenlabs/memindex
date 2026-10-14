// SPDX-License-Identifier: Apache-2.0
//
// LemonSqueezy webhook payloads in the documented shape
// ({ meta: { event_name, test_mode }, data: { type, id, attributes } }), signed
// the way LemonSqueezy signs them: HMAC-SHA256 hex of the exact body bytes.
// Secrets here are generated per run; nothing in this file is a real secret.

import { createHmac, randomBytes } from 'node:crypto';
import type { HostingBillingConfig } from '../../../src/server/hosting/config.js';

export const generateSecret = (): string => `whsec_test_${randomBytes(16).toString('hex')}`;

export const HOSTING_VARIANT = '90001';
export const OTHER_PRODUCT_VARIANT = '12345';

export function sign(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

/** Pretty-printed on purpose: that is how LemonSqueezy sends it, and a re-stringified body would not match. */
export const encode = (payload: unknown): string => JSON.stringify(payload, null, 2);

export function orderCreated(opts: {
  orderId: string;
  email?: string | null;
  variantId?: string;
  testMode?: boolean;
  status?: string;
}) {
  return {
    meta: { event_name: 'order_created', test_mode: opts.testMode ?? true, webhook_id: randomBytes(4).toString('hex') },
    data: {
      type: 'orders',
      id: opts.orderId,
      attributes: {
        store_id: 1,
        identifier: `ident-${opts.orderId}`,
        order_number: 1,
        user_name: 'Test Buyer',
        user_email: opts.email === undefined ? 'buyer@example.test' : opts.email,
        currency: 'USD',
        status: opts.status ?? 'paid',
        first_order_item: { id: 1, order_id: Number(opts.orderId), product_id: 7, variant_id: Number(opts.variantId ?? HOSTING_VARIANT) },
        test_mode: opts.testMode ?? true,
        created_at: '2026-10-14T12:00:00.000000Z',
        updated_at: '2026-10-14T12:00:00.000000Z',
      },
    },
  };
}

export function subscriptionEvent(opts: {
  event: string;
  subscriptionId: string;
  orderId: string;
  status?: string;
  endsAt?: string | null;
  updatedAt?: string;
  variantId?: string;
  testMode?: boolean;
}) {
  return {
    meta: { event_name: opts.event, test_mode: opts.testMode ?? true, webhook_id: randomBytes(4).toString('hex') },
    data: {
      type: 'subscriptions',
      id: opts.subscriptionId,
      attributes: {
        store_id: 1,
        customer_id: 5,
        order_id: Number(opts.orderId),
        product_id: 7,
        variant_id: Number(opts.variantId ?? HOSTING_VARIANT),
        user_email: 'buyer@example.test',
        status: opts.status ?? 'active',
        cancelled: opts.event === 'subscription_cancelled',
        ends_at: opts.endsAt ?? null,
        test_mode: opts.testMode ?? true,
        created_at: '2026-10-14T12:00:00.000000Z',
        updated_at: opts.updatedAt ?? '2026-10-14T12:00:01.000000Z',
      },
    },
  };
}

export function orderRefunded(orderId: string, status: 'refunded' | 'partial_refund') {
  const p = orderCreated({ orderId, status });
  p.meta.event_name = 'order_refunded';
  p.data.attributes.updated_at = '2026-10-15T09:00:00.000000Z';
  return p;
}

export function testConfig(secret: string, over: Partial<HostingBillingConfig> = {}): HostingBillingConfig {
  return {
    mode: 'test',
    webhookSecret: secret,
    variantIds: [HOSTING_VARIANT],
    publicUrl: 'https://memory.example.test',
    retentionDays: 30,
    ...over,
  };
}

export function hostingEnv(secret: string, over: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    MEMINDEX_HOSTING_BILLING: 'test',
    MEMINDEX_LEMONSQUEEZY_WEBHOOK_SECRET: secret,
    MEMINDEX_LEMONSQUEEZY_VARIANT_IDS: HOSTING_VARIANT,
    MEMINDEX_PUBLIC_URL: 'https://memory.example.test',
    ...over,
  };
}
